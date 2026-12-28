import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { db } from "@/lib/db";
import { ensurePlans } from "@/lib/domain/billing/plans";
import { runBillingReconcile, runBillingSweep } from "@/lib/domain/billing/lifecycle";

const startedAt = new Date();
const createdUserIds: string[] = [];
const createdWorkspaceIds: string[] = [];
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_SECRET = process.env.PAYSTACK_SECRET_KEY;

function ctx() {
  return {
    jobId: "test",
    attempt: 1,
    payload: {},
    log: () => undefined,
  };
}

async function makeWorkspace() {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const user = await db.user.create({
    data: {
      email: `lifecycle-${suffix}@test.local`,
      emailHash: `lifecycle-${suffix}`,
      name: "Lifecycle Test",
      passwordHash: "not-used",
      emailVerifiedAt: new Date(),
    },
  });
  const workspace = await db.workspace.create({
    data: { name: "Lifecycle WS", slug: `lifecycle-${suffix}` },
  });
  createdUserIds.push(user.id);
  createdWorkspaceIds.push(workspace.id);
  return { user, workspace };
}

async function planId(code: string): Promise<string> {
  const plan = await db.plan.findUnique({ where: { code } });
  if (!plan) throw new Error(`missing plan ${code}`);
  return plan.id;
}

beforeAll(async () => {
  await ensurePlans();
  process.env.PAYSTACK_SECRET_KEY = "sk_test_lifecycle";
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

afterAll(async () => {
  await db.billingPayment.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.billingCheckout.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.subscription.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.jobRecord.deleteMany({
    where: {
      createdAt: { gte: startedAt },
      kind: { in: ["billing_sweep", "billing_reconcile", "billing_reminder_marker", "billing_disable_subscription"] },
    },
  });
  await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await db.plan.updateMany({ where: { code: { in: ["RESEARCHER", "PROFESSIONAL", "TEAM"] } }, data: { paystackPlanCode: null } }).catch(() => undefined);
  if (ORIGINAL_SECRET === undefined) delete process.env.PAYSTACK_SECRET_KEY;
  else process.env.PAYSTACK_SECRET_KEY = ORIGINAL_SECRET;
  globalThis.fetch = ORIGINAL_FETCH;
});

describe("billing lifecycle", () => {
  test("sweep cancels expired trials and skips renewal reminders for non-renewing subscriptions", async () => {
    const { workspace } = await makeWorkspace();
    const researcher = await planId("RESEARCHER");
    const trial = await db.subscription.create({
      data: {
        workspaceId: workspace.id,
        planId: researcher,
        status: "TRIALING",
        provider: "none",
        currentPeriodEnd: new Date(Date.now() - 60_000),
      },
    });
    const nonRenewing = await db.subscription.create({
      data: {
        workspaceId: workspace.id,
        planId: researcher,
        status: "ACTIVE",
        provider: "paystack",
        providerRef: "SUB_sweep_nonrenew",
        providerCustomerRef: "CUS_sweep_nonrenew",
        cancelAtPeriodEnd: true,
        currentPeriodEnd: new Date(Date.now() + 24 * 3600 * 1000),
      },
    });

    await runBillingSweep(ctx());

    expect((await db.subscription.findUnique({ where: { id: trial.id } }))?.status).toBe("CANCELED");
    expect((await db.subscription.findUnique({ where: { id: nonRenewing.id } }))?.status).toBe("ACTIVE");
    const reminder = await db.jobRecord.findFirst({
      where: { idempotencyKey: { contains: `renewal-reminder-${nonRenewing.id}` } },
    });
    expect(reminder).toBeNull();
  });

  test("sweep syncs an expired Paystack row before downgrading it", async () => {
    const { workspace } = await makeWorkspace();
    const researcher = await planId("RESEARCHER");
    await db.plan.update({ where: { code: "RESEARCHER" }, data: { paystackPlanCode: "PLN_lifecycle_researcher" } });
    const sub = await db.subscription.create({
      data: {
        workspaceId: workspace.id,
        planId: researcher,
        status: "ACTIVE",
        provider: "paystack",
        providerRef: "SUB_sweep_active",
        providerCustomerRef: "CUS_sweep_active",
        providerCustomerId: "42",
        currentPeriodEnd: new Date(Date.now() - 60_000),
      },
    });
    const future = new Date(Date.now() + 25 * 24 * 3600 * 1000);
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (String(input) === "https://api.paystack.co/subscription/SUB_sweep_active") {
        return Response.json({
          status: true,
          data: {
            subscription_code: "SUB_sweep_active",
            status: "active",
            plan: { plan_code: "PLN_lifecycle_researcher" },
            customer: { id: 42, customer_code: "CUS_sweep_active" },
            next_payment_date: future.toISOString(),
          },
        });
      }
      throw new Error(`unexpected URL ${String(input)}`);
    }) as typeof globalThis.fetch;

    await runBillingSweep(ctx());
    const after = await db.subscription.findUnique({ where: { id: sub.id } });
    expect(after?.status).toBe("ACTIVE");
    expect(after?.currentPeriodEnd?.getTime()).toBeGreaterThan(Date.now());
  });

  test("reconcile marks a permanently invalid checkout FAILED instead of retrying forever", async () => {
    const { workspace } = await makeWorkspace();
    const checkout = await db.billingCheckout.create({
      data: {
        reference: "FS-lifecycle-invalid",
        workspaceId: workspace.id,
        userId: "missing",
        planCode: "RESEARCHER",
        amountSubunit: 3900,
        currency: "USD",
        status: "PENDING",
        createdAt: new Date(Date.now() - 5 * 60 * 1000),
      },
    });
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://api.paystack.co/transaction/verify/")) {
        return Response.json({
          status: true,
          data: {
            id: 888001,
            status: "success",
            reference: checkout.reference,
            amount: 9999,
            currency: "USD",
            paid_at: new Date().toISOString(),
            metadata: JSON.stringify({ workspaceId: workspace.id, planCode: "RESEARCHER", checkoutReference: checkout.reference }),
            customer: { id: 42, customer_code: "CUS_bad_checkout" },
          },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    }) as typeof globalThis.fetch;

    await runBillingReconcile(ctx());
    const after = await db.billingCheckout.findUnique({ where: { id: checkout.id } });
    expect(after?.status).toBe("FAILED");
    expect(after?.failureReason).toContain("Reconcile");
  });
});
