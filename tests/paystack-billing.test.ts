// Paystack billing: USD conversion, signature verification, hosted checkout
// initialization and server-side settlement against the real database.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { db } from "@/lib/db";
import { ensurePlans } from "@/lib/domain/billing/plans";
import {
  initializeCheckout,
  processPaystackWebhook,
  usdMicrosToPaystackAmount,
  verifyAndSettleCheckout,
  verifyPaystackWebhook,
} from "@/lib/domain/billing/paystack";
import { getEntitlements } from "@/lib/domain/billing/entitlements";

const SECRET = "sk_test_paystack_unit";
const WEBHOOK_SECRET = "whsec_paystack_unit";
const ORIGINAL_SECRET = process.env.PAYSTACK_SECRET_KEY;
const ORIGINAL_WEBHOOK = process.env.PAYSTACK_WEBHOOK_SECRET;
const ORIGINAL_FETCH = globalThis.fetch;

const createdUserIds: string[] = [];
const createdWorkspaceIds: string[] = [];
const createdCheckoutRefs: string[] = [];

function signedHeader(raw: string, secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000)): string {
  const signature = createHmac("sha512", secret).update(`${timestamp}.`).update(raw).digest("hex");
  return `t=${timestamp},v1=k1:${signature}`;
}

beforeAll(async () => {
  await ensurePlans();
  process.env.PAYSTACK_SECRET_KEY = SECRET;
  process.env.PAYSTACK_WEBHOOK_SECRET = WEBHOOK_SECRET;
});

afterEach(async () => {
  process.env.PAYSTACK_SECRET_KEY = SECRET;
  process.env.PAYSTACK_WEBHOOK_SECRET = WEBHOOK_SECRET;
  globalThis.fetch = ORIGINAL_FETCH;
  await db.billingWebhookEvent.deleteMany({ where: { type: { in: ["unknown.event", "charge.success.test"] } } });
  if (createdCheckoutRefs.length) {
    await db.billingPayment.deleteMany({ where: { reference: { in: createdCheckoutRefs } } });
    await db.billingCheckout.deleteMany({ where: { reference: { in: createdCheckoutRefs.splice(0) } } });
  }
});

afterAll(async () => {
  await db.subscription.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await db.plan.updateMany({ where: { code: { in: ["RESEARCHER", "PROFESSIONAL", "TEAM"] } }, data: { paystackPlanCode: null } }).catch(() => undefined);
  if (ORIGINAL_SECRET === undefined) delete process.env.PAYSTACK_SECRET_KEY;
  else process.env.PAYSTACK_SECRET_KEY = ORIGINAL_SECRET;
  if (ORIGINAL_WEBHOOK === undefined) delete process.env.PAYSTACK_WEBHOOK_SECRET;
  else process.env.PAYSTACK_WEBHOOK_SECRET = ORIGINAL_WEBHOOK;
  globalThis.fetch = ORIGINAL_FETCH;
});

async function makeWorkspace() {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const user = await db.user.create({
    data: {
      email: `paystack-${suffix}@test.local`,
      emailHash: `paystack-${suffix}`,
      name: "Paystack Test",
      passwordHash: "not-used",
      emailVerifiedAt: new Date(),
    },
  });
  const workspace = await db.workspace.create({ data: { name: "Paystack WS", slug: `paystack-${suffix}` } });
  await db.membership.create({ data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" } });
  createdUserIds.push(user.id);
  createdWorkspaceIds.push(workspace.id);
  return { user, workspace };
}

describe("Paystack conversion and signatures", () => {
  test("USD micros convert to whole-cent Paystack subunits", () => {
    expect(usdMicrosToPaystackAmount(39_000_000)).toBe(3900);
    expect(usdMicrosToPaystackAmount(299_000_000)).toBe(29900);
    expect(() => usdMicrosToPaystackAmount(0)).toThrow();
    expect(() => usdMicrosToPaystackAmount(12345)).toThrow();
  });

  test("Paystack-Signature header verifies and stale/tampered headers fail", () => {
    const raw = JSON.stringify({ event: "charge.success", data: { reference: "x" } });
    expect(verifyPaystackWebhook(raw, { paystackSignature: signedHeader(raw) })).toBe("signed");
    expect(() => verifyPaystackWebhook(raw + " ", { paystackSignature: signedHeader(raw) })).toThrow();
    expect(() =>
      verifyPaystackWebhook(raw, { paystackSignature: signedHeader(raw, WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600) }),
    ).toThrow();
  });

  test("legacy x-paystack-signature uses the secret key", () => {
    const raw = JSON.stringify({ event: "charge.success", data: {} });
    const legacy = createHmac("sha512", SECRET).update(raw).digest("hex");
    expect(verifyPaystackWebhook(raw, { legacySignature: legacy })).toBe("legacy");
    expect(() => verifyPaystackWebhook(raw, { legacySignature: "0".repeat(128) })).toThrow();
  });
});

describe("hosted checkout and settlement", () => {
  test("initializes, verifies, settles a subscription and is idempotent", async () => {
    const { user, workspace } = await makeWorkspace();
    await db.plan.update({ where: { code: "RESEARCHER" }, data: { paystackPlanCode: "PLN_test_researcher" } });
    await db.plan.update({ where: { code: "PROFESSIONAL" }, data: { paystackPlanCode: "PLN_test_professional" } });
    await db.plan.update({ where: { code: "TEAM" }, data: { paystackPlanCode: "PLN_test_team" } });

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.paystack.co/transaction/initialize") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { reference: string };
        createdCheckoutRefs.push(body.reference);
        return Response.json({ status: true, data: { authorization_url: "https://checkout.paystack.test/pay", reference: body.reference } });
      }
      if (url.startsWith("https://api.paystack.co/transaction/verify/")) {
        const reference = decodeURIComponent(url.split("/").pop() ?? "");
        return Response.json({
          status: true,
          data: {
            id: 987654,
            status: "success",
            reference,
            amount: 29900,
            currency: "USD",
            paid_at: new Date().toISOString(),
            channel: "card",
            receipt_number: "RCPT-1",
            metadata: JSON.stringify({ workspaceId: workspace.id, planCode: "TEAM", checkoutReference: reference }),
            customer: { id: 42, customer_code: "CUS_test" },
          },
        });
      }
      if (url.startsWith("https://api.paystack.co/subscription")) {
        return Response.json({
          status: true,
          data: [
            {
              subscription_code: "SUB_test",
              status: "active",
              plan: { plan_code: "PLN_test_team" },
              customer: { id: 42, customer_code: "CUS_test" },
              next_payment_date: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
            },
          ],
        });
      }
      throw new Error(`unexpected Paystack URL: ${url}`);
    }) as typeof globalThis.fetch;

    const checkout = await initializeCheckout({
      workspaceId: workspace.id,
      userId: user.id,
      email: user.email,
      planCode: "TEAM",
      origin: "https://app.example",
    });
    expect(checkout.provider).toBe("paystack");
    expect(checkout.amountSubunit).toBe(29900);
    const row = await db.billingCheckout.findUnique({ where: { reference: checkout.reference } });
    expect(row?.status).toBe("PENDING");
    expect(row?.authorizationUrl).toBe("https://checkout.paystack.test/pay");

    const settled = await verifyAndSettleCheckout({ workspaceId: workspace.id, reference: checkout.reference });
    expect(settled.status).toBe("SUCCEEDED");
    expect(settled.settledNow).toBe(true);

    const sub = await db.subscription.findUnique({ where: { provider_providerRef: { provider: "paystack", providerRef: "SUB_test" } } });
    expect(sub?.status).toBe("ACTIVE");
    expect(sub?.workspaceId).toBe(workspace.id);
    const ent = await getEntitlements(workspace.id);
    expect(ent.researchRooms).toBe(true);
    expect(ent.ssoScim).toBe(false);

    const again = await verifyAndSettleCheckout({ workspaceId: workspace.id, reference: checkout.reference });
    expect(again.status).toBe("SUCCEEDED");
    expect(again.settledNow).toBe(false);
    expect(await db.subscription.count({ where: { workspaceId: workspace.id, provider: "paystack" } })).toBe(1);
  });

  test("unconfigured Paystack refuses checkout instead of simulating", async () => {
    const { user, workspace } = await makeWorkspace();
    delete process.env.PAYSTACK_SECRET_KEY;
    delete process.env.PAYSTACK_WEBHOOK_SECRET;
    await expect(
      initializeCheckout({
        workspaceId: workspace.id,
        userId: user.id,
        email: user.email,
        planCode: "TEAM",
        origin: "https://app.example",
      }),
    ).rejects.toMatchObject({ code: "CONFIGURATION_REQUIRED" });
  });
});

describe("webhook processing", () => {
  test("valid event is claimed once and duplicates are ignored", async () => {
    const raw = JSON.stringify({ event: "unknown.event", data: { id: "1" } });
    const headers = { paystackSignature: signedHeader(raw) };
    const first = await processPaystackWebhook(raw, headers);
    expect(first.outcome).toBe("skipped");
    const second = await processPaystackWebhook(raw, headers);
    expect(second.outcome).toBe("duplicate");
  });
});
