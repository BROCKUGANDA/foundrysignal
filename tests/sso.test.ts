// OIDC SSO integration tests. The identity provider's HTTP endpoints are a
// fake fetch; the id_token is signed with a real RSA key. All state, user,
// membership and session writes go to the real database.
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { ensurePlans } from "@/lib/domain/billing/plans";

mock.module("next/headers", () => ({
  cookies: async () => ({ get: (_n: string) => undefined, set: () => {}, delete: () => {} }),
}));

const { db } = await import("@/lib/db");
const sso = await import("@/lib/auth/sso");

const ISSUER = "https://idp.example";
const CLIENT_ID = "fs-client";
const CLIENT_SECRET = "fs-secret";
const KID = "test-key-1";
const suffix = randomBytes(6).toString("hex");
const createdUserIds: string[] = [];
const createdWorkspaceIds: string[] = [];
let ssoWorkspaceId = "";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const { privateKey: otherPrivateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, use: "sig", alg: "RS256" };

function signIdToken(claims: Record<string, unknown>, key = privateKey): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256", typ: "JWT", kid: KID });
  const payload = encode(claims);
  const signingInput = `${header}.${payload}`;
  const signature = createSign("RSA-SHA256").update(signingInput).sign(key).toString("base64url");
  return `${signingInput}.${signature}`;
}

function discoveryFetch(): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
      });
    }
    throw new Error(`unexpected provider URL: ${url}`);
  }) as typeof fetch;
}

interface FlowOptions {
  email?: string;
  emailVerified?: boolean;
  claimOverrides?: Record<string, unknown>;
  tokenFetcher?: (nonce: string) => string;
}

async function runFlow(options: FlowOptions = {}) {
  const { url } = await sso.startSso({ fetchImpl: discoveryFetch() });
  const authorize = new URL(url);
  const nonce = authorize.searchParams.get("nonce") ?? "";
  const state = authorize.searchParams.get("state") ?? "";
  const claims = {
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: "subject-1",
    exp: Math.floor(Date.now() / 1000) + 300,
    iat: Math.floor(Date.now() / 1000),
    nonce,
    email: options.email ?? `sso-${suffix}@corp.example`,
    email_verified: options.emailVerified ?? true,
    ...options.claimOverrides,
  };
  const idToken = options.tokenFetcher ? options.tokenFetcher(nonce) : signIdToken(claims);
  const fetchImpl = (async (input: string | URL | Request) => {
    const target = String(input);
    if (target === `${ISSUER}/jwks`) return Response.json({ keys: [jwk] });
    if (target === `${ISSUER}/token`) return Response.json({ id_token: idToken, token_type: "Bearer" });
    throw new Error(`unexpected provider URL: ${target}`);
  }) as typeof fetch;
  const result = await sso.completeSso({ code: "code-123", state, ip: "127.0.0.1", fetchImpl });
  if (result.userId) createdUserIds.push(result.userId);
  if (result.workspaceId && result.workspaceId !== ssoWorkspaceId) createdWorkspaceIds.push(result.workspaceId);
  return result;
}

async function makeEnterpriseWorkspace(tag: string) {
  const workspace = await db.workspace.create({ data: { name: `SSO ${tag}`, slug: `sso-${tag}-${suffix}`, kind: "TEAM" } });
  const plan = await db.plan.findUnique({ where: { code: "ENTERPRISE" } });
  if (!plan) throw new Error("ENTERPRISE plan missing");
  await db.subscription.create({
    data: { workspaceId: workspace.id, planId: plan.id, status: "ACTIVE", provider: "paystack", providerRef: `sso-${tag}-${suffix}` },
  });
  return workspace;
}

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SITE_URL = "http://127.0.0.1:3000";
  process.env.SSO_ISSUER_URL = ISSUER;
  process.env.SSO_CLIENT_ID = CLIENT_ID;
  process.env.SSO_CLIENT_SECRET = CLIENT_SECRET;
  delete process.env.SSO_ALLOWED_DOMAINS;
  await ensurePlans();
  const workspace = await makeEnterpriseWorkspace("default");
  ssoWorkspaceId = workspace.id;
  process.env.SSO_DEFAULT_WORKSPACE_ID = ssoWorkspaceId;
  process.env.SSO_DEFAULT_ROLE = "ANALYST";
});

afterEach(async () => {
  delete process.env.SSO_ALLOWED_DOMAINS;
  process.env.SSO_DEFAULT_WORKSPACE_ID = ssoWorkspaceId;
  process.env.SSO_DEFAULT_ROLE = "ANALYST";
  await db.user.deleteMany({ where: { id: { in: createdUserIds.splice(0) } } });
  await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds.splice(0) } } });
  await db.oAuthState.deleteMany({});
});

afterAll(async () => {
  delete process.env.SSO_DEFAULT_WORKSPACE_ID;
  delete process.env.SSO_DEFAULT_ROLE;
  await db.workspace.deleteMany({ where: { id: ssoWorkspaceId } });
  await db.$disconnect();
});

describe("SSO start", () => {
  test("builds an authorization URL with PKCE, nonce and a site-derived redirect", async () => {
    const { url } = await sso.startSso({ fetchImpl: discoveryFetch() });
    const parsed = new URL(url);
    expect(parsed.origin).toBe(ISSUER);
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(parsed.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:3000/api/v1/auth/sso/callback");
    expect(parsed.searchParams.get("scope")).toContain("openid");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect((parsed.searchParams.get("nonce") ?? "").length).toBeGreaterThan(30);
    expect((parsed.searchParams.get("state") ?? "").length).toBeGreaterThan(30);
  });
});

describe("SSO callback", () => {
  test("a valid id_token signs in a new user into the Enterprise SSO workspace", async () => {
    const result = await runFlow();
    expect(result.isNew).toBe(true);
    expect(result.mfaRequired).toBe(false);
    expect(result.workspaceId).toBe(ssoWorkspaceId);
    const membership = await db.membership.findFirst({ where: { userId: result.userId } });
    expect(membership?.role).toBe("ANALYST");
  });

  test("state is single-use", async () => {
    const { url } = await sso.startSso({ fetchImpl: discoveryFetch() });
    const authorize = new URL(url);
    const nonce = authorize.searchParams.get("nonce") ?? "";
    const state = authorize.searchParams.get("state") ?? "";
    const idToken = signIdToken({
      iss: ISSUER, aud: CLIENT_ID, sub: "s", exp: Math.floor(Date.now() / 1000) + 300,
      nonce, email: `sso-${suffix}@corp.example`, email_verified: true,
    });
    const fetchImpl = (async (input: string | URL | Request) => {
      const target = String(input);
      if (target === `${ISSUER}/jwks`) return Response.json({ keys: [jwk] });
      if (target === `${ISSUER}/token`) return Response.json({ id_token: idToken });
      throw new Error(`unexpected ${target}`);
    }) as typeof fetch;
    const first = await sso.completeSso({ code: "c", state, ip: "127.0.0.1", fetchImpl });
    createdUserIds.push(first.userId);
    if (first.workspaceId && first.workspaceId !== ssoWorkspaceId) createdWorkspaceIds.push(first.workspaceId);
    await expect(sso.completeSso({ code: "c", state, ip: "127.0.0.1", fetchImpl })).rejects.toMatchObject({
      message: "This sign-in request was already used.",
    });
  });

  test("rejects a token signed by a different key", async () => {
    await expect(
      runFlow({ tokenFetcher: (nonce) =>
        signIdToken({ iss: ISSUER, aud: CLIENT_ID, nonce, exp: Math.floor(Date.now() / 1000) + 300, email: `sso-${suffix}@corp.example`, email_verified: true }, otherPrivateKey) }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  test("rejects a nonce that does not match the stored state", async () => {
    await expect(
      runFlow({ tokenFetcher: () =>
        signIdToken({ iss: ISSUER, aud: CLIENT_ID, nonce: "not-the-nonce", exp: Math.floor(Date.now() / 1000) + 300, email: `sso-${suffix}@corp.example`, email_verified: true }) }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  test("rejects an expired token", async () => {
    await expect(runFlow({ claimOverrides: { exp: Math.floor(Date.now() / 1000) - 3600 } })).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
  });

  test("rejects a wrong audience", async () => {
    await expect(runFlow({ claimOverrides: { aud: "some-other-client" } })).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
  });

  test("rejects an unverified email", async () => {
    await expect(runFlow({ emailVerified: false })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  test("domain allowlist forbids other domains", async () => {
    process.env.SSO_ALLOWED_DOMAINS = "corp.example";
    await expect(runFlow({ email: `sso-${suffix}@other.example` })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const allowed = await runFlow({ email: `sso-${suffix}@corp.example` });
    expect(allowed.userId).toBeTruthy();
  });

  test("JIT provisioning joins the configured workspace with the configured role", async () => {
    const workspace = await makeEnterpriseWorkspace("acme");
    createdWorkspaceIds.push(workspace.id);
    process.env.SSO_DEFAULT_WORKSPACE_ID = workspace.id;
    process.env.SSO_DEFAULT_ROLE = "VIEWER";
    const result = await runFlow({ email: `sso-${suffix}@corp.example` });
    expect(result.workspaceId).toBe(workspace.id);
    const membership = await db.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: workspace.id, userId: result.userId } },
    });
    expect(membership?.role).toBe("VIEWER");
  });

  test("refuses SSO when the configured workspace has no Enterprise entitlement", async () => {
    const workspace = await db.workspace.create({ data: { name: "No SSO", slug: `no-sso-${suffix}`, kind: "TEAM" } });
    createdWorkspaceIds.push(workspace.id);
    process.env.SSO_DEFAULT_WORKSPACE_ID = workspace.id;
    await expect(runFlow({ email: `no-sso-${suffix}@corp.example` })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.user.count({ where: { email: `no-sso-${suffix}@corp.example` } })).toBe(0);
  });
});
