import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { SignedXml } from "xml-crypto";
import { ensurePlans } from "@/lib/domain/billing/plans";

mock.module("next/headers", () => ({
  cookies: async () => ({ get: (_n: string) => undefined, set: () => {}, delete: () => {} }),
}));

const { db } = await import("@/lib/db");
const sso = await import("@/lib/auth/sso");

const ISSUER = "https://saml-idp.example";
const ENTRYPOINT = "https://saml-idp.example/sso";
const SP_ENTITY = "http://127.0.0.1:3000/api/v1/auth/sso";
const ACS = "http://127.0.0.1:3000/api/v1/auth/sso/callback";
const suffix = randomBytes(6).toString("hex");
const createdUserIds: string[] = [];
const createdWorkspaceIds: string[] = [];
let ssoWorkspaceId = "";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const { privateKey: otherPrivateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

interface SamlOverrides {
  email?: string;
  inResponseTo?: string;
  issuer?: string;
  audience?: string;
  notOnOrAfter?: string;
  status?: string;
  signKey?: typeof privateKey;
  unsigned?: boolean;
  tamperAfterSign?: boolean;
}

function buildSamlResponse(requestId: string, options: SamlOverrides = {}): string {
  const email = options.email ?? `saml-${suffix}@corp.example`;
  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000).toISOString();
  const notOnOrAfter = options.notOnOrAfter ?? new Date(now.getTime() + 300_000).toISOString();
  const issuer = options.issuer ?? ISSUER;
  const inResponseTo = options.inResponseTo ?? requestId;
  const audience = options.audience ?? SP_ENTITY;
  const status = options.status ?? "urn:oasis:names:tc:SAML:2.0:status:Success";
  const assertionId = `_assert_${randomBytes(6).toString("hex")}`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_resp_${suffix}" Version="2.0" IssueInstant="${now.toISOString()}" Destination="${ACS}" InResponseTo="${inResponseTo}">
  <saml:Issuer>${escapeXml(issuer)}</saml:Issuer>
  <samlp:Status><samlp:StatusCode Value="${status}"/></samlp:Status>
  <saml:Assertion ID="${assertionId}" Version="2.0" IssueInstant="${now.toISOString()}">
    <saml:Issuer>${escapeXml(issuer)}</saml:Issuer>
    <saml:Subject>
      <saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${escapeXml(email)}</saml:NameID>
      <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
        <saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${ACS}" InResponseTo="${inResponseTo}"/>
      </saml:SubjectConfirmation>
    </saml:Subject>
    <saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}">
      <saml:AudienceRestriction><saml:Audience>${escapeXml(audience)}</saml:Audience></saml:AudienceRestriction>
    </saml:Conditions>
    <saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="_session"/>
    <saml:AttributeStatement>
      <saml:Attribute Name="email"><saml:AttributeValue>${escapeXml(email)}</saml:AttributeValue></saml:Attribute>
    </saml:AttributeStatement>
  </saml:Assertion>
</samlp:Response>`;
  if (options.unsigned) return xml;
  const signer = new SignedXml({
    privateKey: (options.signKey ?? privateKey).export({ type: "pkcs8", format: "pem" }).toString(),
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
  });
  signer.addReference({
    xpath: "//*[local-name(.)='Assertion']",
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
    transforms: [
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ],
  });
  signer.computeSignature(xml, { location: { reference: "//*[local-name(.)='Assertion']", action: "append" } });
  const signed = signer.getSignedXml();
  return options.tamperAfterSign
    ? signed.replace("</saml:Assertion>", "<saml:Extra>tampered</saml:Extra></saml:Assertion>")
    : signed;
}

async function startAndRequest(): Promise<{ state: string; requestId: string; url: string }> {
  const { url, state, protocol } = await sso.startSso();
  expect(protocol).toBe("SAML");
  const entity = await db.oAuthState.findUniqueOrThrow({ where: { stateHash: sha256Hex(state) } });
  return { state, requestId: entity.codeVerifier, url };
}

async function complete(email?: string, options: SamlOverrides = {}) {
  const { state, requestId } = await startAndRequest();
  const response = buildSamlResponse(requestId, { email, ...options });
  return sso.completeSaml({
    samlResponse: Buffer.from(response).toString("base64"),
    relayState: state,
    ip: "127.0.0.1",
  });
}

async function makeEnterpriseWorkspace(tag: string) {
  const workspace = await db.workspace.create({ data: { name: `SAML ${tag}`, slug: `saml-${tag}-${suffix}`, kind: "TEAM" } });
  const plan = await db.plan.findUnique({ where: { code: "ENTERPRISE" } });
  if (!plan) throw new Error("ENTERPRISE plan missing");
  await db.subscription.create({
    data: { workspaceId: workspace.id, planId: plan.id, status: "ACTIVE", provider: "paystack", providerRef: `saml-${tag}-${suffix}` },
  });
  return workspace;
}

beforeAll(async () => {
  delete process.env.SSO_ISSUER_URL;
  delete process.env.SSO_CLIENT_ID;
  delete process.env.SSO_CLIENT_SECRET;
  delete process.env.SSO_PROTOCOL;
  delete process.env.SAML_SP_PRIVATE_KEY;
  process.env.NEXT_PUBLIC_SITE_URL = "http://127.0.0.1:3000";
  process.env.SAML_ENTRYPOINT_URL = ENTRYPOINT;
  process.env.SAML_ISSUER = ISSUER;
  process.env.SAML_IDP_CERT = publicPem;
  process.env.SAML_SP_ENTITY_ID = SP_ENTITY;
  await ensurePlans();
  const workspace = await makeEnterpriseWorkspace("default");
  ssoWorkspaceId = workspace.id;
  process.env.SSO_DEFAULT_WORKSPACE_ID = ssoWorkspaceId;
  process.env.SSO_DEFAULT_ROLE = "ANALYST";
});

afterEach(async () => {
  process.env.SSO_DEFAULT_WORKSPACE_ID = ssoWorkspaceId;
  process.env.SSO_DEFAULT_ROLE = "ANALYST";
  delete process.env.SSO_ALLOWED_DOMAINS;
  await db.user.deleteMany({ where: { id: { in: createdUserIds.splice(0) } } });
  await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds.splice(0) } } });
  await db.oAuthState.deleteMany({});
});

afterAll(async () => {
  delete process.env.SAML_ENTRYPOINT_URL;
  delete process.env.SAML_ISSUER;
  delete process.env.SAML_IDP_CERT;
  delete process.env.SAML_SP_ENTITY_ID;
  delete process.env.SSO_DEFAULT_WORKSPACE_ID;
  delete process.env.SSO_DEFAULT_ROLE;
  await db.workspace.deleteMany({ where: { id: ssoWorkspaceId } });
  await db.$disconnect();
});

describe("SAML SSO", () => {
  test("builds a Redirect-binding AuthnRequest with state and preserves the request id", async () => {
    const { url, state, requestId } = await startAndRequest();
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(ENTRYPOINT);
    expect(parsed.searchParams.get("RelayState")).toBe(state);
    expect(parsed.searchParams.get("SAMLRequest")).toBeTruthy();
    expect(requestId.startsWith("_")).toBe(true);
    expect((await db.oAuthState.findFirst({ where: { provider: "SAML" } }))?.nonce).toBe(requestId);
  });

  test("accepts a signed assertion and JIT-provisions the Enterprise workspace", async () => {
    const email = `saml-${suffix}@corp.example`;
    const result = await complete(email);
    createdUserIds.push(result.userId);
    expect(result.isNew).toBe(true);
    expect(result.workspaceId).toBe(ssoWorkspaceId);
    const membership = await db.membership.findFirst({ where: { userId: result.userId, workspaceId: ssoWorkspaceId } });
    expect(membership?.role).toBe("ANALYST");
  });

  test("rejects an unsigned response and a signature by the wrong key", async () => {
    await expect(complete(undefined, { unsigned: true })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(complete(undefined, { signKey: otherPrivateKey })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  test("rejects a tampered assertion after signing", async () => {
    const { state, requestId } = await startAndRequest();
    const response = buildSamlResponse(requestId, { tamperAfterSign: true });
    await expect(
      sso.completeSaml({ samlResponse: Buffer.from(response).toString("base64"), relayState: state, ip: "127.0.0.1" }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  test("rejects mismatched request id, issuer, audience, expired assertion and failed status", async () => {
    await expect(complete(undefined, { inResponseTo: "_wrong" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(complete(undefined, { issuer: "https://other.example" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(complete(undefined, { audience: "https://other-sp" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(complete(undefined, { notOnOrAfter: new Date(Date.now() - 3_600_000).toISOString() })).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    await expect(complete(undefined, { status: "urn:oasis:names:tc:SAML:2.0:status:AuthnFailed" })).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
  });

  test("state is single-use and rejects replay", async () => {
    const email = `saml-replay-${suffix}@corp.example`;
    const { state, requestId } = await startAndRequest();
    const response = buildSamlResponse(requestId, { email });
    const result = await sso.completeSaml({
      samlResponse: Buffer.from(response).toString("base64"),
      relayState: state,
      ip: "127.0.0.1",
    });
    createdUserIds.push(result.userId);
    await expect(
      sso.completeSaml({
        samlResponse: Buffer.from(response).toString("base64"),
        relayState: state,
        ip: "127.0.0.1",
      }),
    ).rejects.toMatchObject({ message: "This sign-in request was already used." });
  });
});
