// Full-stack edge cases: validated pagination, single-endpoint webhook test
// delivery, and registration terms-version enforcement.
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { ZodError } from "zod";
import { db } from "@/lib/db";
import { parseVentureQuery } from "@/lib/contracts/venture-query";
import { queueWebhookTest } from "@/lib/domain/webhooks/service";
import { registerUser } from "@/lib/auth/service";

const suffix = randomBytes(6).toString("hex");
const createdWorkspaceIds: string[] = [];

afterAll(async () => {
  await db.webhookEndpoint.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
  await db.$disconnect();
});

describe("venture query validation", () => {
  test("rejects negative cursors, oversized limits and unknown sort", () => {
    expect(() => parseVentureQuery(new URLSearchParams("cursor=-1"))).toThrow(ZodError);
    expect(() => parseVentureQuery(new URLSearchParams("limit=61"))).toThrow(ZodError);
    expect(() => parseVentureQuery(new URLSearchParams("limit=0"))).toThrow(ZodError);
    expect(() => parseVentureQuery(new URLSearchParams("sort=NOPE"))).toThrow(ZodError);
    expect(() => parseVentureQuery(new URLSearchParams("hasToken=maybe"))).toThrow(ZodError);
  });

  test("accepts and normalizes valid filters", () => {
    const parsed = parseVentureQuery(new URLSearchParams("q=helio&hasRepo=true&hasToken=false&sort=NAME&cursor=10&limit=60"));
    expect(parsed).toEqual({
      q: "helio",
      category: undefined,
      status: undefined,
      ecosystem: undefined,
      hasRepo: true,
      hasToken: false,
      sort: "NAME",
      cursor: 10,
      limit: 60,
    });
  });
});

describe("webhook test delivery", () => {
  test("queues exactly one delivery for the selected endpoint only", async () => {
    const ws = await db.workspace.create({ data: { name: "edge-webhook", slug: `edge-webhook-${suffix}` } });
    createdWorkspaceIds.push(ws.id);
    const selected = await db.webhookEndpoint.create({
      data: { workspaceId: ws.id, url: "https://selected.example/hook", secret: "s1" },
    });
    const other = await db.webhookEndpoint.create({
      data: { workspaceId: ws.id, url: "https://other.example/hook", secret: "s2" },
    });

    const deliveryId = await queueWebhookTest(selected.id, ws.id);
    expect(deliveryId).toBeTruthy();
    expect(await db.webhookDelivery.count({ where: { endpointId: selected.id } })).toBe(1);
    expect(await db.webhookDelivery.count({ where: { endpointId: other.id } })).toBe(0);

    // Another workspace cannot target this endpoint.
    const foreign = await db.workspace.create({ data: { name: "edge-other", slug: `edge-other-${suffix}` } });
    createdWorkspaceIds.push(foreign.id);
    expect(await queueWebhookTest(selected.id, foreign.id)).toBeNull();
  });
});

describe("registration terms version", () => {
  test("stale terms version is rejected with 409 CONFLICT", async () => {
    await expect(
      registerUser(
        {
          email: `edge-${suffix}@test.local`,
          password: "correct-password-123",
          userType: "VENTURE_INVESTOR",
          acceptTerms: true,
          termsVersion: "1999-01-01",
        },
        `edge-ip-${suffix}`,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
