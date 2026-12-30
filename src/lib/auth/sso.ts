/**
 * Enterprise SSO via OpenID Connect (authorization code + PKCE + nonce).
 *
 * Security rules enforced here:
 *  - State is 256-bit random, stored only as SHA-256, single-use, 10-minute TTL.
 *  - PKCE S256 and an OIDC nonce are bound to the state server-side.
 *  - redirect_uri is derived exclusively from NEXT_PUBLIC_SITE_URL.
 *  - The id_token is verified locally: RS256 signature against the provider
 *    JWKS, issuer, audience, expiry and nonce. A token that fails any check
 *    never signs anyone in.
 *  - Only a provider-asserted VERIFIED email is used to identify the person.
 *  - Optional SSO_ALLOWED_DOMAINS restricts which email domains may use SSO.
 *  - Optional just-in-time provisioning into SSO_DEFAULT_WORKSPACE_ID with
 *    SSO_DEFAULT_ROLE (default ANALYST, never OWNER unless configured so).
 *  - Enrolled TOTP accounts still get a step-up challenge and no session.
 */
import { createPublicKey, randomBytes, verify as cryptoVerify } from "node:crypto";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { recordAudit } from "@/lib/domain/shared/audit";
import { acceptInvitation, revokePendingInvitationsForEmail } from "@/lib/domain/workspaces/invitations";
import { assertSeatAvailable } from "@/lib/domain/workspaces/seats";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { getEntitlements, isEntitled } from "@/lib/domain/billing/entitlements";
import { createSession, emailHash, hashPassword, sha256 } from "./session";
import { pkceChallenge } from "./oauth";
import { issueMfaChallenge } from "./mfa";

type FetchImpl = typeof globalThis.fetch;

export const SSO_PROVIDER = "SSO";
const STATE_TTL_MS = 10 * 60 * 1000;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const WORKSPACE_ROLES = ["OWNER", "ADMIN", "ANALYST", "VIEWER"] as const;

export function ssoConfigured(): boolean {
  return Boolean(process.env.SSO_ISSUER_URL && process.env.SSO_CLIENT_ID && process.env.SSO_CLIENT_SECRET);
}

function ssoConfig() {
  if (!ssoConfigured()) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "SSO is not configured.", false, {
      requiredEnv: ["SSO_ISSUER_URL", "SSO_CLIENT_ID", "SSO_CLIENT_SECRET"],
    });
  }
  return {
    issuer: process.env.SSO_ISSUER_URL!.trim().replace(/\/+$/, ""),
    clientId: process.env.SSO_CLIENT_ID!,
    clientSecret: process.env.SSO_CLIENT_SECRET!,
  };
}

function siteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL;
  if (!raw) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "NEXT_PUBLIC_SITE_URL is required for SSO.", false, {
      requiredEnv: ["NEXT_PUBLIC_SITE_URL"],
    });
  }
  return raw.replace(/\/+$/, "");
}

export function ssoRedirectUri(): string {
  return `${siteUrl()}/api/v1/auth/sso/callback`;
}

export interface SsoDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

let discoveryCache: { configuredIssuer: string; data: SsoDiscovery; at: number } | null = null;

export async function discoverSso(fetchImpl: FetchImpl, issuer: string): Promise<SsoDiscovery> {
  if (discoveryCache && discoveryCache.configuredIssuer === issuer && Date.now() - discoveryCache.at < DISCOVERY_TTL_MS) {
    return discoveryCache.data;
  }
  let res: Response;
  try {
    res = await fetchImpl(`${issuer}/.well-known/openid-configuration`);
  } catch {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The SSO provider could not be reached.", true);
  }
  if (!res.ok) {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", `SSO discovery failed (HTTP ${res.status}).`, true);
  }
  const doc = (await res.json().catch(() => ({}))) as Partial<SsoDiscovery>;
  if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The SSO discovery document is incomplete.", true);
  }
  const data: SsoDiscovery = {
    issuer: typeof doc.issuer === "string" && doc.issuer ? doc.issuer : issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    jwks_uri: doc.jwks_uri,
  };
  discoveryCache = { configuredIssuer: issuer, data, at: Date.now() };
  return data;
}

export async function startSso(input: { inviteToken?: string; fetchImpl?: FetchImpl } = {}): Promise<{ url: string; state: string }> {
  const { issuer, clientId } = ssoConfig();
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const discovery = await discoverSso(fetchImpl, issuer);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  await db.oAuthState.create({
    data: {
      stateHash: sha256(state),
      provider: SSO_PROVIDER,
      codeVerifier: verifier,
      nonce,
      inviteToken: input.inviteToken || null,
      expires: new Date(Date.now() + STATE_TTL_MS),
    },
  });
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: ssoRedirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
  });
  return { url: `${discovery.authorization_endpoint}?${query.toString()}`, state };
}

interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Buffer;
}

export function decodeJwt(token: string): DecodedJwt {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !p)) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token is malformed.", false);
  }
  const [rawHeader, rawPayload, rawSignature] = parts;
  try {
    return {
      header: JSON.parse(Buffer.from(rawHeader, "base64url").toString("utf8")),
      payload: JSON.parse(Buffer.from(rawPayload, "base64url").toString("utf8")),
      signingInput: `${rawHeader}.${rawPayload}`,
      signature: Buffer.from(rawSignature, "base64url"),
    };
  } catch {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token is malformed.", false);
  }
}

export async function verifyIdToken(
  idToken: string,
  opts: { issuer: string; clientId: string; nonce: string; jwksUri: string; fetchImpl: FetchImpl },
): Promise<Record<string, unknown>> {
  const { header, payload, signingInput, signature } = decodeJwt(idToken);
  if (header.alg !== "RS256") {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token uses an unsupported algorithm.", false);
  }

  let jwksRes: Response;
  try {
    jwksRes = await opts.fetchImpl(opts.jwksUri);
  } catch {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The SSO signing keys could not be fetched.", true);
  }
  if (!jwksRes.ok) {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The SSO signing keys could not be fetched.", true);
  }
  const jwks = (await jwksRes.json().catch(() => ({}))) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const keys = jwks.keys ?? [];
  const key = keys.find((k) => k.kid === header.kid) ?? (keys.length === 1 ? keys[0] : undefined);
  if (!key) {
    throw new ApiHttpError("UNAUTHENTICATED", "No matching SSO signing key.", false);
  }

  let valid = false;
  try {
    valid = cryptoVerify("RSA-SHA256", Buffer.from(signingInput), createPublicKey({ key, format: "jwk" }), signature);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token signature is invalid.", false);
  }

  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(payload.aud) ? payload.aud.map(String) : [String(payload.aud ?? "")];
  if (payload.iss !== opts.issuer) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token issuer does not match.", false);
  }
  if (!audiences.includes(opts.clientId)) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token audience does not match.", false);
  }
  if (typeof payload.exp !== "number" || payload.exp < now - 60) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token has expired.", false);
  }
  if (typeof payload.iat === "number" && payload.iat > now + 300) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token was issued in the future.", false);
  }
  if (!opts.nonce || payload.nonce !== opts.nonce) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO id_token nonce does not match.", false);
  }
  return payload;
}

function allowedDomains(): string[] {
  return (process.env.SSO_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

/** Consumes state, exchanges the code, verifies the id_token and signs in. */
export async function completeSso(input: {
  code: string;
  state: string;
  ip: string;
  fetchImpl?: FetchImpl;
}): Promise<{
  userId: string;
  workspaceId: string | null;
  isNew: boolean;
  mfaRequired: boolean;
  challenge: string | null;
  inviteToken: string | null;
}> {
  const { issuer, clientId, clientSecret } = ssoConfig();
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  if (!input.code || !input.state) {
    throw new ApiHttpError("VALIDATION_FAILED", "The provider returned an incomplete callback.", false);
  }

  const state = await db.oAuthState.findUnique({ where: { stateHash: sha256(input.state) } });
  if (!state || state.provider !== SSO_PROVIDER) {
    throw new ApiHttpError("VALIDATION_FAILED", "Invalid SSO state.", false);
  }
  if (state.usedAt) {
    throw new ApiHttpError("VALIDATION_FAILED", "This sign-in request was already used.", false);
  }
  if (state.expires < new Date()) {
    throw new ApiHttpError("VALIDATION_FAILED", "This sign-in request has expired. Try again.", false);
  }
  const consumed = await db.oAuthState.updateMany({ where: { id: state.id, usedAt: null }, data: { usedAt: new Date() } });
  if (consumed.count !== 1) {
    throw new ApiHttpError("VALIDATION_FAILED", "This sign-in request was already used.", false);
  }

  const discovery = await discoverSso(fetchImpl, issuer);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: ssoRedirectUri(),
    client_id: clientId,
    client_secret: clientSecret,
    code_verifier: state.codeVerifier,
  });
  let tokenResponse: Response;
  try {
    tokenResponse = await fetchImpl(discovery.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: body.toString(),
    });
  } catch {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The SSO provider could not be reached.", true);
  }
  if (!tokenResponse.ok) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO provider rejected the sign-in request.", false);
  }
  const tokenJson = (await tokenResponse.json().catch(() => ({}))) as Record<string, unknown>;
  const idToken = typeof tokenJson.id_token === "string" ? tokenJson.id_token : "";
  if (!idToken) {
    throw new ApiHttpError("UNAUTHENTICATED", "The SSO provider returned no id_token.", false);
  }

  const claims = await verifyIdToken(idToken, {
    issuer: discovery.issuer,
    clientId,
    nonce: state.nonce ?? "",
    jwksUri: discovery.jwks_uri,
    fetchImpl,
  });

  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  const emailVerified = claims.email_verified === true || claims.email_verified === "true";
  if (!email || !emailVerified) {
    throw new ApiHttpError("VALIDATION_FAILED", "The SSO identity has no verified email address.", false);
  }
  const domain = email.split("@")[1] ?? "";
  const allowed = allowedDomains();
  if (allowed.length > 0 && !allowed.includes(domain)) {
    throw new ApiHttpError("FORBIDDEN", "This email domain is not allowed to sign in through SSO.", false);
  }

  const configuredWorkspaceId = process.env.SSO_DEFAULT_WORKSPACE_ID?.trim();
  let configuredWorkspace: { id: string } | null = null;
  if (configuredWorkspaceId) {
    const workspace = await db.workspace.findUnique({ where: { id: configuredWorkspaceId }, select: { id: true } });
    if (!workspace) {
      throw new ApiHttpError("CONFIGURATION_REQUIRED", "SSO_DEFAULT_WORKSPACE_ID does not exist.", false);
    }
    const entitlements = await getEntitlements(workspace.id);
    if (!isEntitled(entitlements, "ssoScim")) {
      throw new ApiHttpError("FORBIDDEN", "SSO is not enabled for this workspace's plan.", false);
    }
    configuredWorkspace = workspace;
  }

  const eHash = emailHash(email);
  const configuredRole = (process.env.SSO_DEFAULT_ROLE ?? "ANALYST").toUpperCase();
  const role = (WORKSPACE_ROLES as readonly string[]).includes(configuredRole) ? configuredRole : "ANALYST";
  let user = await db.user.findUnique({ where: { emailHash: eHash } });
  let isNew = false;
  if (user && user.status !== "ACTIVE") {
    throw new ApiHttpError("FORBIDDEN", "This account is not active.", false);
  }
  if (user && !user.emailVerifiedAt) {
    throw new ApiHttpError(
      "CONFLICT",
      "This email has an unverified account. Verify it with the original password before linking a provider.",
      false,
    );
  }

  let targetWorkspaceId: string | null = null;
  if (!user) {
    if (!configuredWorkspace) {
      throw new ApiHttpError("FORBIDDEN", "SSO is not enabled for any workspace on this account.", false);
    }
    const passwordHash = await hashPassword(randomBytes(32).toString("base64url"));
    user = await withWorkspaceLock(configuredWorkspace.id, async (tx) => {
      await assertSeatAvailable(tx, configuredWorkspace.id);
      const created = await tx.user.create({
        data: {
          email,
          emailHash: eHash,
          passwordHash,
          platformRole: "USER",
          userType: "VENTURE_INVESTOR",
          emailVerifiedAt: new Date(),
        },
      });
      await tx.membership.create({ data: { workspaceId: configuredWorkspace.id, userId: created.id, role } });
      await revokePendingInvitationsForEmail(tx, configuredWorkspace.id, eHash);
      return created;
    });
    isNew = true;
    targetWorkspaceId = configuredWorkspace.id;
  } else if (configuredWorkspace) {
    await withWorkspaceLock(configuredWorkspace.id, async (tx) => {
      const membership = await tx.membership.findUnique({
        where: { workspaceId_userId: { workspaceId: configuredWorkspace.id, userId: user!.id } },
      });
      if (!membership) {
        await assertSeatAvailable(tx, configuredWorkspace.id);
        await tx.membership.create({ data: { workspaceId: configuredWorkspace.id, userId: user!.id, role } });
      }
      await revokePendingInvitationsForEmail(tx, configuredWorkspace.id, eHash);
    });
    targetWorkspaceId = configuredWorkspace.id;
  } else {
    const memberships = await db.membership.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    for (const membership of memberships) {
      const entitlements = await getEntitlements(membership.workspaceId);
      if (isEntitled(entitlements, "ssoScim")) {
        targetWorkspaceId = membership.workspaceId;
        break;
      }
    }
    if (!targetWorkspaceId) {
      throw new ApiHttpError("FORBIDDEN", "SSO is not enabled for any workspace on this account.", false);
    }
    await withWorkspaceLock(targetWorkspaceId, async (tx) => {
      await revokePendingInvitationsForEmail(tx, targetWorkspaceId!, eHash);
    });
  }

  const mfa = await db.mfaCredential.findUnique({ where: { userId: user.id } });
  if (mfa?.enabled) {
    const challenge = await issueMfaChallenge(user.id);
    if (!challenge) throw new ApiHttpError("INTERNAL", "Could not issue a second-factor challenge.", false);
    await recordAudit({
      actorId: user.id,
      action: isNew ? "AUTH_SSO_REGISTER" : "AUTH_SSO_SIGNIN",
      targetType: "USER",
      targetId: user.id,
      summary: "SSO sign-in requires second factor",
      metadata: { ip: input.ip, issuer: discovery.issuer },
    });
    return {
      userId: user.id,
      workspaceId: targetWorkspaceId,
      isNew,
      mfaRequired: true,
      challenge,
      inviteToken: state.inviteToken ?? null,
    };
  }

  const session = await createSession(user.id, targetWorkspaceId ?? undefined);

  if (state.inviteToken) {
    try {
      await acceptInvitation({ userId: user.id, userEmailHash: user.emailHash, sessionId: session.sessionId, token: state.inviteToken });
    } catch {
      console.info(JSON.stringify({ level: "info", component: "sso", message: "invitation acceptance failed after sign-in" }));
    }
  }

  await recordAudit({
    actorId: user.id,
    action: isNew ? "AUTH_SSO_REGISTER" : "AUTH_SSO_SIGNIN",
    targetType: "USER",
    targetId: user.id,
    summary: `SSO ${isNew ? "registration" : "sign-in"}`,
    metadata: { ip: input.ip, issuer: discovery.issuer, domain },
  });
  return {
    userId: user.id,
    workspaceId: targetWorkspaceId,
    isNew,
    mfaRequired: false,
    challenge: null,
    inviteToken: state.inviteToken ?? null,
  };
}
