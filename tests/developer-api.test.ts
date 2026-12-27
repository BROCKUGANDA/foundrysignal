// Developer API + webhooks: key hashing, scope matching, quota enforcement,
// signature verification. Real DB for the key/quota rows (cleaned up after).
import { describe, test, expect, afterAll } from "bun:test";
import { db } from "@/lib/db";
import { generateApiKey, hashApiKey, hasScope, resolveApiKey, enforceApiQuota } from "@/lib/api/auth";
import { emitWebhookEvent, attemptDelivery, signWebhook, verifyWebhookSignature } from "@/lib/domain/webhooks/service";
import { ensurePlans } from "@/lib/domain/billing/plans";

const createdKeyIds: string[] = [];
const createdUserIds: string[] = [];
const createdPlanCodes: string[] = [];

async function makeKey(opts: { scopes?: string; apiLimit?: number } = {}) {
  const user = await db.user.create({
    data: {
      email: `devapi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`,
      emailHash: `h-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: "Dev API",
      passwordHash: "not-used-in-this-test",
    },
  });
  const workspace = await db.workspace.create({ data: { name: "Dev API WS", slug: `devapi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } });
  await db.membership.create({ data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" } });
  const planCode = `TEST_API_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  createdPlanCodes.push(planCode);
  const plan = await db.plan.create({
    data: {
      code: planCode,
      name: "Test API plan",
      monthlyPriceMicros: 0,
      entitlementsJson: JSON.stringify({ apiAccess: true, apiMonthlyCalls: opts.apiLimit ?? 2 }),
      sort: 999,
    },
  });
  await db.subscription.create({
    data: { workspaceId: workspace.id, planId: plan.id, status: "ACTIVE", provider: "paystack", providerRef: `sub-${workspace.id}` },
  });
  const key = generateApiKey();
  const row = await db.apiKey.create({
    data: {
      userId: user.id,
      workspaceId: workspace.id,
      name: "test",
      prefix: key.prefix,
      keyHash: key.hash,
      scopes: opts.scopes ?? "read:ventures",
    },
  });
  createdKeyIds.push(row.id);
  createdUserIds.push(user.id);
  return { plaintext: key.plaintext, row, workspaceId: workspace.id };
}

afterAll(async () => {
  await db.apiUsage.deleteMany({ where: { apiKeyId: { in: createdKeyIds } } });
  await db.apiKey.deleteMany({ where: { id: { in: createdKeyIds } } });
  await db.membership.deleteMany({ where: { userId: { in: createdUserIds } } });
  await db.workspace.deleteMany({ where: { memberships: { none: {} }, name: "Dev API WS" } });
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await db.plan.deleteMany({ where: { code: { in: createdPlanCodes } } });
});

describe("API key primitives", () => {
  test("generated keys are prefixed, distinct, and only stored as a hash", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.plaintext.startsWith(a.prefix)).toBe(true);
    expect(a.plaintext).not.toBe(b.plaintext);
    expect(a.hash).toBe(hashApiKey(a.plaintext));
    expect(a.hash).not.toContain(a.plaintext);
  });

  test("scope matching: exact scope, wildcard, and refusal", () => {
    expect(hasScope(["read:ventures"], "read:ventures")).toBe(true);
    expect(hasScope(["read:ventures"], "read:markets")).toBe(false);
    expect(hasScope(["*"], "read:markets")).toBe(true);
    expect(hasScope([], "read:ventures")).toBe(false);
  });
});

describe("API key resolution + quota (real DB)", () => {
  test("valid key resolves to its workspace; unknown key is rejected", async () => {
    const { plaintext, workspaceId } = await makeKey();
    const ctx = await resolveApiKey(plaintext);
    expect(ctx.workspaceId).toBe(workspaceId);
    expect(ctx.scopes).toEqual(["read:ventures"]);
    await expect(resolveApiKey("fs_nope_not-a-key")).rejects.toThrow();
    await expect(resolveApiKey(null)).rejects.toThrow();
  });

  test("revoked key stops resolving", async () => {
    const { plaintext, row } = await makeKey();
    await db.apiKey.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    await expect(resolveApiKey(plaintext)).rejects.toThrow();
  });

  test("quota blocks once the monthly count is reached", async () => {
    await ensurePlans();
    const { plaintext } = await makeKey({ apiLimit: 2 });
    const ctx = await resolveApiKey(plaintext);
    await enforceApiQuota(ctx); // 0 used
    await db.apiUsage.createMany({
      data: [
        { apiKeyId: ctx.keyId, endpoint: "/api/v1/dev/ventures", status: 200 },
        { apiKeyId: ctx.keyId, endpoint: "/api/v1/dev/ventures", status: 200 },
      ],
    });
    await expect(enforceApiQuota(ctx)).rejects.toThrow();
  });
});

describe("webhook signatures", () => {
  const secret = "whsec_test_secret";
  const body = JSON.stringify({ id: "evt_1", kind: "venture.created", data: { slug: "x" } });

  test("a freshly signed body verifies", () => {
    const header = signWebhook(secret, body);
    expect(verifyWebhookSignature(secret, body, header)).toBe(true);
  });

  test("delivery posts the signed body and records DELIVERED", async () => {
    const workspace = await db.workspace.create({ data: { name: "Dev API WS", slug: `wh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } });
    const endpoint = await db.webhookEndpoint.create({
      data: { workspaceId: workspace.id, url: "https://receiver.example/hook", secret, eventKinds: JSON.stringify(["venture.created"]) },
    });
    await emitWebhookEvent(workspace.id, "venture.created", { slug: "probe" });
    await emitWebhookEvent(workspace.id, "alert.triggered", { ignored: true }); // filtered: not subscribed
    const delivery = await db.webhookDelivery.findFirst({ where: { endpointId: endpoint.id } });
    let seen: { url: string; body?: string; signature?: string } | null = null;
    const fakeFetch = (async (url: string, opts?: { body?: string; headers?: Record<string, string> }) => {
      seen = { url, body: opts?.body, signature: opts?.headers?.["x-foundrysignal-signature"] };
      return { status: 204, body: "", contentType: "text/plain", finalUrl: url };
    }) as unknown as Parameters<typeof attemptDelivery>[1];
    expect(await attemptDelivery(delivery!.id, fakeFetch)).toBe("DELIVERED");
    expect(seen!.url).toBe("https://receiver.example/hook");
    expect(verifyWebhookSignature(secret, seen!.body!, seen!.signature!)).toBe(true);
    expect((await db.webhookDelivery.findUnique({ where: { id: delivery!.id } }))!.status).toBe("DELIVERED");
    expect(await db.webhookDelivery.count({ where: { endpointId: endpoint.id } })).toBe(1);
    await db.webhookEndpoint.delete({ where: { id: endpoint.id } });
  });

  test("a non-2xx receiver marks the attempt FAILED and schedules a retry", async () => {
    const workspace = await db.workspace.create({ data: { name: "Dev API WS", slug: `wh2-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } });
    const endpoint = await db.webhookEndpoint.create({ data: { workspaceId: workspace.id, url: "https://receiver.example/down", secret } });
    await emitWebhookEvent(workspace.id, "venture.updated", { slug: "probe" });
    const delivery = await db.webhookDelivery.findFirst({ where: { endpointId: endpoint.id } });
    const failingFetch = (async () => ({ status: 500, body: "", contentType: "text/plain", finalUrl: "" })) as unknown as Parameters<typeof attemptDelivery>[1];
    expect(await attemptDelivery(delivery!.id, failingFetch)).toBe("FAILED");
    const after = await db.webhookDelivery.findUnique({ where: { id: delivery!.id } });
    expect(after!.status).toBe("FAILED");
    expect(after!.responseStatus).toBe(500);
    expect(after!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() - 1000);
    await db.webhookEndpoint.delete({ where: { id: endpoint.id } });
  });

  test("tampered body, wrong secret, and stale timestamp all fail", () => {
    const header = signWebhook(secret, body);
    expect(verifyWebhookSignature(secret, body + " ", header)).toBe(false);
    expect(verifyWebhookSignature("whsec_other", body, header)).toBe(false);
    const stale = signWebhook(secret, body, Math.floor(Date.now() / 1000) - 3600);
    expect(verifyWebhookSignature(secret, body, stale)).toBe(false);
    expect(verifyWebhookSignature(secret, body, "garbage")).toBe(false);
  });
});
