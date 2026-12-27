// Billing lifecycle worker — keeps Paystack subscriptions honest.
//
//   1. Daily sweep: expired local periods become PAST_DUE (entitlements fall
//      back to Explorer); Paystack subscriptions ending within 3 days get one
//      renewal reminder per owner/admin per period.
//   2. Reconciliation every 2 minutes: pending checkouts are verified against
//      Paystack so a closed tab cannot lose a payment; Paystack subscriptions
//      with a fallback ref or near/after period end are synchronized from the
//      provider.

import { registerJob, enqueue } from "@/lib/jobs/queue";
import { db } from "@/lib/db";
import { sendRenewalReminderEmail } from "./notifications";
import { getPaystackStatus, syncPaystackSubscription, verifyAndSettleCheckout } from "./paystack";

const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_WINDOW_DAYS = 3;
const RECONCILE_INTERVAL_MS = 2 * 60 * 1000;
const RECONCILE_BATCH = 10;

function dayKey(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

function bucketKey(): number {
  return Math.floor(Date.now() / RECONCILE_INTERVAL_MS);
}

registerJob("billing_sweep", async (ctx) => {
  const now = new Date();

  // 1. Expired active periods → PAST_DUE (entitlements fall back to Explorer).
  const expired = await db.subscription.updateMany({
    where: { status: "ACTIVE", currentPeriodEnd: { lt: now } },
    data: { status: "PAST_DUE" },
  });

  // 2. Renewal reminders for active Paystack subscriptions ending soon.
  const soon = new Date(now.getTime() + REMINDER_WINDOW_DAYS * DAY_MS);
  const expiring = await db.subscription.findMany({
    where: {
      provider: "paystack",
      status: "ACTIVE",
      currentPeriodEnd: { gte: now, lte: soon },
    },
  });

  let reminders = 0;
  for (const sub of expiring) {
    if (!sub.currentPeriodEnd) continue;
    const periodKey = sub.currentPeriodEnd.toISOString().slice(0, 10);
    const markerKey = `renewal-reminder-${sub.id}-${periodKey}`;
    const existing = await db.jobRecord.findUnique({ where: { idempotencyKey: markerKey } });
    if (existing) continue;
    const plan = await db.plan.findUnique({ where: { id: sub.planId } });
    const daysRemaining = Math.max(1, Math.ceil((sub.currentPeriodEnd.getTime() - now.getTime()) / DAY_MS));
    await sendRenewalReminderEmail({
      workspaceId: sub.workspaceId,
      planName: plan?.name ?? "FoundrySignal",
      periodEnd: periodKey,
      daysRemaining,
    });
    await enqueue({
      kind: "billing_reminder_marker",
      idempotencyKey: markerKey,
      payload: { subscriptionId: sub.id, periodKey },
    });
    reminders += 1;
  }

  // 3. Reschedule tomorrow (unique daily key; overlap-safe).
  await enqueue({
    kind: "billing_sweep",
    idempotencyKey: `billing-sweep-${dayKey(1)}`,
    payload: { scheduledFor: dayKey(1) },
    delayMs: DAY_MS,
    maxAttempts: 5,
  });

  ctx.log("billing sweep done", { expired: expired.count, reminders, expiring: expiring.length });
});

registerJob("billing_reminder_marker", async (ctx) => {
  ctx.log("renewal reminder recorded");
});

registerJob("billing_reconcile", async (ctx) => {
  const status = await getPaystackStatus();
  if (!status.checkoutReady) {
    ctx.log("billing reconcile skipped — Paystack checkout not configured");
    await scheduleNextReconcile();
    return;
  }

  const now = new Date();
  const pending = await db.billingCheckout.findMany({
    where: { status: "PENDING", createdAt: { lt: new Date(now.getTime() - 60_000) } },
    orderBy: { createdAt: "asc" },
    take: RECONCILE_BATCH,
  });
  let confirmed = 0;
  let abandoned = 0;
  for (const checkout of pending) {
    try {
      const result = await verifyAndSettleCheckout({ workspaceId: checkout.workspaceId, reference: checkout.reference });
      if (result.status === "SUCCEEDED") confirmed += 1;
      if (result.status === "ABANDONED" || (result.status === "PENDING" && checkout.createdAt.getTime() < now.getTime() - DAY_MS)) {
        await db.billingCheckout.updateMany({
          where: { id: checkout.id, status: "PENDING" },
          data: { status: "ABANDONED" },
        });
        abandoned += 1;
      }
    } catch (err) {
      ctx.log("checkout reconcile failed", { reference: checkout.reference, error: String(err).slice(0, 200) });
    }
  }

  const candidates = await db.subscription.findMany({
    where: { provider: "paystack", status: { in: ["ACTIVE", "PAST_DUE"] } },
    orderBy: { updatedAt: "asc" },
    take: RECONCILE_BATCH * 2,
  });
  let synced = 0;
  const soon = new Date(now.getTime() + DAY_MS);
  for (const sub of candidates) {
    const needsSync =
      sub.providerRef?.startsWith("checkout:") ||
      sub.status === "PAST_DUE" ||
      (sub.currentPeriodEnd !== null && sub.currentPeriodEnd <= soon);
    if (!needsSync) continue;
    try {
      const result = await syncPaystackSubscription(sub.id);
      if (result.synced) synced += 1;
    } catch (err) {
      ctx.log("subscription reconcile failed", { subscriptionId: sub.id, error: String(err).slice(0, 200) });
    }
  }

  ctx.log("billing reconcile done", { checkedCheckouts: pending.length, confirmed, abandoned, synced });
  await scheduleNextReconcile();
});

async function scheduleNextReconcile(): Promise<void> {
  await enqueue({
    kind: "billing_reconcile",
    idempotencyKey: `billing-reconcile-${bucketKey() + 1}`,
    payload: { scheduledFor: new Date(Date.now() + RECONCILE_INTERVAL_MS).toISOString() },
    delayMs: RECONCILE_INTERVAL_MS,
    maxAttempts: 3,
  });
}

/** Boot-time kick-off: schedule today's sweep if none is pending/completed. */
export async function ensureBillingSweepScheduled(): Promise<void> {
  await enqueue({
    kind: "billing_sweep",
    idempotencyKey: `billing-sweep-${dayKey()}`,
    payload: { scheduledFor: dayKey() },
    maxAttempts: 5,
  });
}

/** Boot-time kick-off for Paystack reconciliation (safe when unconfigured). */
export async function ensureBillingReconcileScheduled(): Promise<void> {
  await enqueue({
    kind: "billing_reconcile",
    idempotencyKey: `billing-reconcile-${bucketKey()}`,
    payload: { scheduledFor: new Date(Date.now() + RECONCILE_INTERVAL_MS).toISOString() },
    delayMs: RECONCILE_INTERVAL_MS,
    maxAttempts: 3,
  });
}
