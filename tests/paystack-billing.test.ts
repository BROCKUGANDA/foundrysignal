// Paystack billing: USD conversion, signature verification, hosted checkout
// initialization and server-side settlement against the real database.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { db } from "@/lib/db";
import { ensurePlans } from "@/lib/domain/billing/plans";
import {
  disablePaystackSubscriptionForLocal,
  initializeCheckout,
  processPaystackWebhook,
  syncPaystackSubscription,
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
const createdEventIds: string[] = [];

function planResponse(planCode: string, amount: number, currency = "USD", interval = "monthly") {
  return Response.json({
    status: true,
    data: { plan_code: planCode, name: planCode, amount, currency, interval },
  });
}

function setAllPlanCodes() {
  return Promise.all([
    db.plan.update({ where: { code: "RESEARCHER" }, data: { paystackPlanCode: "PLN_test_researcher" } }),
    db.plan.update({ where: { code: "PROFESSIONAL" }, data: { paystackPlanCode: "PLN_test_professional" } }),
    db.plan.update({ where: { code: "TEAM" }, data: { paystackPlanCode: "PLN_test_team" } }),
  ]);
}

async function makeActiveSubscription(workspaceId: string, planCode: string, providerRef: string, extra: { customerCode?: string; periodEnd?: Date; status?: string } = {}) {
  const plan = await db.plan.findUnique({ where: { code: planCode } });
  if (!plan) throw new Error(`missing plan ${planCode}`);
  return db.subscription.create({
    data: {
      workspaceId,
      planId: plan.id,
      status: extra.status ?? "ACTIVE",
      provider: "paystack",
      providerRef,
      providerCustomerRef: extra.customerCode ?? `CUS_${providerRef}`,
      providerCustomerId: "42",
      currentPeriodEnd: extra.periodEnd ?? new Date(Date.now() + 20 * 24 * 3600 * 1000),
    },
  });
}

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
  if (createdEventIds.length) {
    await db.billingWebhookEvent.deleteMany({ where: { eventId: { in: createdEventIds.splice(0) } } });
  }
  await db.billingWebhookEvent.deleteMany({ where: { type: { in: ["unknown.event", "charge.success.test"] } } });
  await db.jobRecord.deleteMany({ where: { kind: "billing_disable_subscription" } });
  if (createdCheckoutRefs.length) {
    await db.billingPayment.deleteMany({ where: { reference: { in: createdCheckoutRefs } } });
    await db.billingCheckout.deleteMany({ where: { reference: { in: createdCheckoutRefs.splice(0) } } });
  }
});

afterAll(async () => {
  await db.billingPayment.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.billingCheckout.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.auditEvent.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.billingWebhookEvent.deleteMany({ where: { eventId: { in: createdEventIds.splice(0) } } });
  await db.jobRecord.deleteMany({ where: { kind: "billing_disable_subscription" } });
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
      if (url === "https://api.paystack.co/plan/PLN_test_team") {
        return planResponse("PLN_test_team", 29900);
      }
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
    createdEventIds.push(first.eventId);
    expect(first.outcome).toBe("skipped");
    const second = await processPaystackWebhook(raw, headers);
    expect(second.outcome).toBe("duplicate");
  });

  test("transient Paystack verification errors propagate for retry and release the event claim", async () => {
    const raw = JSON.stringify({ event: "charge.success", data: { reference: "TRANS-1" } });
    globalThis.fetch = (async () =>
      Response.json({ status: false, message: "Service unavailable" }, { status: 503 })) as typeof globalThis.fetch;
    await expect(processPaystackWebhook(raw, { paystackSignature: signedHeader(raw) })).rejects.toThrow(/TRANSIENT/);
    expect(
      await db.billingWebhookEvent.count({
        where: { type: "charge.success", payloadJson: { contains: "TRANS-1" } },
      }),
    ).toBe(0);
  });
});

describe("payment flow edge cases", () => {
  test("refuses checkout when the live Paystack plan price drifts from the local catalog", async () => {
    const { user, workspace } = await makeWorkspace();
    await setAllPlanCodes();
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (String(input) === "https://api.paystack.co/plan/PLN_test_team") {
        return planResponse("PLN_test_team", 12345);
      }
      throw new Error(`unexpected URL ${String(input)}`);
    }) as typeof globalThis.fetch;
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

  test("blocks duplicate active same-plan checkout and reuses a pending checkout", async () => {
    await setAllPlanCodes();
    let initializeCalls = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.paystack.co/plan/PLN_test_team") return planResponse("PLN_test_team", 29900);
      if (url === "https://api.paystack.co/transaction/initialize") {
        initializeCalls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { reference: string };
        createdCheckoutRefs.push(body.reference);
        return Response.json({ status: true, data: { authorization_url: "https://checkout.paystack.test/pay", reference: body.reference } });
      }
      throw new Error(`unexpected URL ${url}`);
    }) as typeof globalThis.fetch;

    const active = await makeWorkspace();
    await makeActiveSubscription(active.workspace.id, "TEAM", "SUB_dup_active", { customerCode: "CUS_dup" });
    await expect(
      initializeCheckout({
        workspaceId: active.workspace.id,
        userId: active.user.id,
        email: active.user.email,
        planCode: "TEAM",
        origin: "https://app.example",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const fresh = await makeWorkspace();
    const first = await initializeCheckout({
      workspaceId: fresh.workspace.id,
      userId: fresh.user.id,
      email: fresh.user.email,
      planCode: "TEAM",
      origin: "https://app.example",
    });
    const second = await initializeCheckout({
      workspaceId: fresh.workspace.id,
      userId: fresh.user.id,
      email: fresh.user.email,
      planCode: "TEAM",
      origin: "https://app.example",
    });
    expect(second.reference).toBe(first.reference);
    expect(second.authorizationUrl).toBe(first.authorizationUrl);
    expect(initializeCalls).toBe(1);
  });

  test("plan switch cancels the old local subscription and queues remote disable", async () => {
    const { user, workspace } = await makeWorkspace();
    await setAllPlanCodes();
    const old = await makeActiveSubscription(workspace.id, "RESEARCHER", "SUB_old_switch", { customerCode: "CUS_switch" });
    const newCode = "SUB_new_switch";
    const newPaymentId = 777001;
    let disabledBody: { code?: string; token?: string } | null = null;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.paystack.co/plan/PLN_test_team") return planResponse("PLN_test_team", 29900);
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
            id: newPaymentId,
            status: "success",
            reference,
            amount: 29900,
            currency: "USD",
            paid_at: new Date().toISOString(),
            channel: "card",
            metadata: JSON.stringify({ workspaceId: workspace.id, planCode: "TEAM", checkoutReference: reference }),
            customer: { id: 42, customer_code: "CUS_switch" },
            plan: "PLN_test_team",
          },
        });
      }
      if (url.startsWith("https://api.paystack.co/subscription?") || url.startsWith("https://api.paystack.co/subscription&")) {
        return Response.json({
          status: true,
          data: [
            {
              subscription_code: newCode,
              status: "active",
              plan: { plan_code: "PLN_test_team" },
              customer: { id: 42, customer_code: "CUS_switch" },
              next_payment_date: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
              createdAt: new Date().toISOString(),
            },
          ],
        });
      }
      if (url === `https://api.paystack.co/subscription/${old.providerRef}`) {
        return Response.json({
          status: true,
          data: {
            subscription_code: old.providerRef,
            status: "active",
            email_token: "tok_old_switch",
            plan: { plan_code: "PLN_test_researcher" },
            customer: { id: 42, customer_code: "CUS_switch" },
          },
        });
      }
      if (url === "https://api.paystack.co/subscription/disable") {
        disabledBody = JSON.parse(String(init?.body ?? "{}")) as { code?: string; token?: string };
        return Response.json({ status: true, message: "Subscription disabled", data: "ok" });
      }
      throw new Error(`unexpected URL ${url}`);
    }) as typeof globalThis.fetch;

    const checkout = await initializeCheckout({
      workspaceId: workspace.id,
      userId: user.id,
      email: user.email,
      planCode: "TEAM",
      origin: "https://app.example",
    });
    const settled = await verifyAndSettleCheckout({ workspaceId: workspace.id, reference: checkout.reference });
    expect(settled.status).toBe("SUCCEEDED");
    expect(settled.settledNow).toBe(true);

    const oldAfter = await db.subscription.findUnique({ where: { id: old.id } });
    expect(oldAfter?.status).toBe("CANCELED");
    const newSub = await db.subscription.findUnique({
      where: { provider_providerRef: { provider: "paystack", providerRef: newCode } },
    });
    expect(newSub?.workspaceId).toBe(workspace.id);
    expect(newSub?.status).toBe("ACTIVE");

    const job = await db.jobRecord.findFirst({
      where: { kind: "billing_disable_subscription", payloadJson: { contains: old.id } },
    });
    expect(job).not.toBeNull();

    expect(await disablePaystackSubscriptionForLocal(old.id)).toBe(true);
    expect(disabledBody).toEqual({ code: "SUB_old_switch", token: "tok_old_switch" });
    expect((await db.subscription.findUnique({ where: { id: old.id } }))?.status).toBe("CANCELED");
  });

  test("official refund.processed payload cancels the subscription and records cumulative refund", async () => {
    const { workspace } = await makeWorkspace();
    const sub = await makeActiveSubscription(workspace.id, "RESEARCHER", "SUB_refund_official", { customerCode: "CUS_refund" });
    const payment = await db.billingPayment.create({
      data: {
        workspaceId: workspace.id,
        provider: "paystack",
        providerRef: "TX_REFUND_OFFICIAL",
        reference: "REF_REFUND_OFFICIAL",
        planCode: "RESEARCHER",
        amountSubunit: 3900,
        currency: "USD",
        status: "SUCCEEDED",
        paidAt: new Date(),
      },
    });
    const raw = JSON.stringify({
      event: "refund.processed",
      data: {
        status: "processed",
        transaction_reference: payment.reference,
        refund_reference: "132013318360",
        amount: "3900",
        currency: "USD",
      },
    });
    const outcome = await processPaystackWebhook(raw, { paystackSignature: signedHeader(raw) });
    createdEventIds.push(outcome.eventId);
    expect(outcome.outcome).toBe("processed");

    const updated = await db.billingPayment.findUnique({ where: { id: payment.id } });
    expect(updated?.status).toBe("REFUNDED");
    expect(updated?.refundedAmountSubunit).toBe(3900);
    expect((await db.subscription.findUnique({ where: { id: sub.id } }))?.status).toBe("CANCELED");
    const job = await db.jobRecord.findFirst({
      where: { kind: "billing_disable_subscription", payloadJson: { contains: sub.id } },
    });
    expect(job).not.toBeNull();
  });

  test("partial refunds accumulate and only cancel when fully refunded", async () => {
    const { workspace } = await makeWorkspace();
    const sub = await makeActiveSubscription(workspace.id, "PROFESSIONAL", "SUB_partial_refund", { customerCode: "CUS_partial" });
    const payment = await db.billingPayment.create({
      data: {
        workspaceId: workspace.id,
        provider: "paystack",
        providerRef: "TX_PARTIAL",
        reference: "REF_PARTIAL",
        planCode: "PROFESSIONAL",
        amountSubunit: 9900,
        currency: "USD",
        status: "SUCCEEDED",
        paidAt: new Date(),
      },
    });

    const firstRaw = JSON.stringify({
      event: "refund.processed",
      data: {
        transaction_reference: payment.reference,
        refund_reference: "partial-1",
        deducted_amount: 3000,
        fully_deducted: false,
        currency: "USD",
      },
    });
    const first = await processPaystackWebhook(firstRaw, { paystackSignature: signedHeader(firstRaw) });
    createdEventIds.push(first.eventId);
    expect(first.outcome).toBe("processed");
    const afterFirst = await db.billingPayment.findUnique({ where: { id: payment.id } });
    expect(afterFirst?.status).toBe("PARTIALLY_REFUNDED");
    expect(afterFirst?.refundedAmountSubunit).toBe(3000);
    expect((await db.subscription.findUnique({ where: { id: sub.id } }))?.status).toBe("ACTIVE");

    const secondRaw = JSON.stringify({
      event: "refund.processed",
      data: {
        transaction_reference: payment.reference,
        refund_reference: "partial-2",
        deducted_amount: 6900,
        fully_deducted: false,
        currency: "USD",
      },
    });
    const second = await processPaystackWebhook(secondRaw, { paystackSignature: signedHeader(secondRaw) });
    createdEventIds.push(second.eventId);
    expect(second.outcome).toBe("processed");
    const afterSecond = await db.billingPayment.findUnique({ where: { id: payment.id } });
    expect(afterSecond?.status).toBe("REFUNDED");
    expect(afterSecond?.refundedAmountSubunit).toBe(9900);
    expect((await db.subscription.findUnique({ where: { id: sub.id } }))?.status).toBe("CANCELED");
  });

  test("renewal charge.success accepts grandfathered amounts and extends the period", async () => {
    const { workspace } = await makeWorkspace();
    await setAllPlanCodes();
    const oldEnd = new Date(Date.now() - 60_000);
    const sub = await makeActiveSubscription(workspace.id, "RESEARCHER", "SUB_renewal_ok", {
      customerCode: "CUS_renewal",
      periodEnd: oldEnd,
    });
    const newEnd = new Date(Date.now() + 30 * 24 * 3600 * 1000);
    const txId = 777002;

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://api.paystack.co/transaction/verify/")) {
        const reference = decodeURIComponent(url.split("/").pop() ?? "");
        return Response.json({
          status: true,
          data: {
            id: txId,
            status: "success",
            reference,
            amount: 2500,
            currency: "USD",
            paid_at: new Date().toISOString(),
            channel: "card",
            metadata: JSON.stringify({ workspaceId: workspace.id, planCode: "RESEARCHER" }),
            customer: { id: 42, customer_code: "CUS_renewal" },
            plan: "PLN_test_researcher",
          },
        });
      }
      if (url === "https://api.paystack.co/subscription/SUB_renewal_ok") {
        return Response.json({
          status: true,
          data: {
            subscription_code: "SUB_renewal_ok",
            status: "active",
            email_token: "tok_renewal",
            plan: { plan_code: "PLN_test_researcher" },
            customer: { id: 42, customer_code: "CUS_renewal" },
            next_payment_date: newEnd.toISOString(),
          },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    }) as typeof globalThis.fetch;

    const raw = JSON.stringify({
      event: "charge.success",
      data: { reference: "RENEW-REF-1", customer: { id: 42, customer_code: "CUS_renewal" } },
    });
    const outcome = await processPaystackWebhook(raw, { paystackSignature: signedHeader(raw) });
    createdEventIds.push(outcome.eventId);
    expect(outcome.outcome).toBe("processed");

    const updated = await db.subscription.findUnique({ where: { id: sub.id } });
    expect(updated?.status).toBe("ACTIVE");
    expect(updated?.currentPeriodEnd?.getTime()).toBeGreaterThan(oldEnd.getTime());
    const payment = await db.billingPayment.findUnique({
      where: { providerRef: String(txId) },
    });
    expect(payment?.amountSubunit).toBe(2500);
    expect(payment?.status).toBe("SUCCEEDED");
  });

  test("subscription.create does not overwrite an active older subscription", async () => {
    const { workspace } = await makeWorkspace();
    await setAllPlanCodes();
    const old = await makeActiveSubscription(workspace.id, "RESEARCHER", "SUB_old_create", { customerCode: "CUS_create" });
    const raw = JSON.stringify({
      event: "subscription.create",
      data: {
        status: "active",
        subscription_code: "SUB_new_create",
        plan: { plan_code: "PLN_test_professional" },
        customer: { customer_code: "CUS_create" },
        next_payment_date: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
      },
    });
    const outcome = await processPaystackWebhook(raw, { paystackSignature: signedHeader(raw) });
    createdEventIds.push(outcome.eventId);
    expect(outcome.outcome).toBe("skipped");
    const oldAfter = await db.subscription.findUnique({ where: { id: old.id } });
    expect(oldAfter?.providerRef).toBe("SUB_old_create");
    expect(oldAfter?.status).toBe("ACTIVE");
  });

  test("lost dispute revokes the subscription and refund.failed records an audit", async () => {
    const { workspace } = await makeWorkspace();
    const sub = await makeActiveSubscription(workspace.id, "RESEARCHER", "SUB_dispute", { customerCode: "CUS_dispute" });
    const payment = await db.billingPayment.create({
      data: {
        workspaceId: workspace.id,
        provider: "paystack",
        providerRef: "TX_DISPUTE",
        reference: "REF_DISPUTE",
        planCode: "RESEARCHER",
        amountSubunit: 3900,
        currency: "USD",
        status: "SUCCEEDED",
        paidAt: new Date(),
      },
    });
    const disputeRaw = JSON.stringify({
      event: "charge.dispute.resolve",
      data: {
        id: 3456789,
        status: "resolved",
        resolution: "merchant-accepted",
        transaction: { id: 999, reference: payment.reference, status: "reversed", currency: "USD" },
      },
    });
    const disputeOutcome = await processPaystackWebhook(disputeRaw, { paystackSignature: signedHeader(disputeRaw) });
    createdEventIds.push(disputeOutcome.eventId);
    expect(disputeOutcome.outcome).toBe("processed");
    expect((await db.billingPayment.findUnique({ where: { id: payment.id } }))?.status).toBe("REFUNDED");
    expect((await db.subscription.findUnique({ where: { id: sub.id } }))?.status).toBe("CANCELED");

    const failedPayment = await db.billingPayment.create({
      data: {
        workspaceId: workspace.id,
        provider: "paystack",
        providerRef: "TX_REFUND_FAIL",
        reference: "REF_REFUND_FAIL",
        planCode: "RESEARCHER",
        amountSubunit: 3900,
        currency: "USD",
        status: "SUCCEEDED",
        paidAt: new Date(),
      },
    });
    const failedRaw = JSON.stringify({
      event: "refund.failed",
      data: { id: 5678902, transaction_reference: failedPayment.reference, currency: "USD" },
    });
    const failedOutcome = await processPaystackWebhook(failedRaw, { paystackSignature: signedHeader(failedRaw) });
    createdEventIds.push(failedOutcome.eventId);
    expect(failedOutcome.outcome).toBe("processed");
    expect((await db.billingPayment.findUnique({ where: { id: failedPayment.id } }))?.status).toBe("SUCCEEDED");
    expect(
      await db.auditEvent.count({
        where: { workspaceId: workspace.id, action: "BILLING_REFUND_FAILED", targetId: failedPayment.id },
      }),
    ).toBe(1);
  });

  test("completed Paystack subscriptions map to CANCELED", async () => {
    const { workspace } = await makeWorkspace();
    await setAllPlanCodes();
    const sub = await makeActiveSubscription(workspace.id, "RESEARCHER", "SUB_completed", { customerCode: "CUS_completed" });
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (String(input) === "https://api.paystack.co/subscription/SUB_completed") {
        return Response.json({
          status: true,
          data: {
            subscription_code: "SUB_completed",
            status: "completed",
            plan: { plan_code: "PLN_test_researcher" },
            customer: { id: 42, customer_code: "CUS_completed" },
          },
        });
      }
      throw new Error(`unexpected URL ${String(input)}`);
    }) as typeof globalThis.fetch;
    expect((await syncPaystackSubscription(sub.id)).synced).toBe(true);
    expect((await db.subscription.findUnique({ where: { id: sub.id } }))?.status).toBe("CANCELED");
  });
});
