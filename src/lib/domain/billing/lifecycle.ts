// Billing lifecycle worker — keeps Paystack subscriptions honest.
//
//   1. Daily sweep: expired local periods become PAST_DUE (entitlements fall
//      back to Explorer) and expired trials become CANCELED; active Paystack
//      subscriptions ending within 3 days get one renewal reminder per
//      owner/admin per period.
//   2. Reconciliation every 2 minutes: pending checkouts are verified against
//      Paystack so a closed tab cannot lose a payment; Paystack subscriptions
//      with a fallback ref or near/after period end are synchronized from the
//      provider.
//   3. Remote disable jobs: canceled/superseded/refunded subscriptions are
//      disabled at Paystack with durable retries.

import { registerJob, enqueue, type JobHandlerContext } from "@/lib/jobs/queue";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { sendRenewalReminderEmail } from "./notifications";
import {
  disablePaystackSubscriptionForLocal,
  disableRemotePaystackSubscriptionForLocal,
  getPaystackConfig,
  syncPaystackSubscription,
  verifyAndSettleCheckout,
} from "./paystack";

const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_WINDOW_DAYS = 3;
const RECONCILE_INTERVAL_MS = 2 * 60 * 1000;
const RECONCILE_BATCH = 5;
const RECONCILE_SUBSCRIPTION_BATCH = 10;
const SWEEP_TIMEOUT_MS = 5 * 60 * 1000;
const RECONCILE_TIMEOUT_MS = 5 * 60 * 1000;

function dayKey(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

function bucketKey(): number {
  return Math.floor(Date.now() / RECONCILE_INTERVAL_MS);
}

async function scheduleNextSweep(): Promise<void> {
  await enqueue({
    kind: "billing_sweep",
    idempotencyKey: `billing-sweep-${dayKey(1)}`,
    payload: { scheduledFor: dayKey(1) },
    delayMs: DAY_MS,
    maxAttempts: 5,
    timeoutMs: SWEEP_TIMEOUT_MS,
  });
}

async function scheduleNextReconcile(): Promise<void> {
  await enqueue({
    kind: "billing_reconcile",
    idempotencyKey: `billing-reconcile-${bucketKey() + 1}`,
    payload: { scheduledFor: new Date(Date.now() + RECONCILE_INTERVAL_MS).toISOString() },
    delayMs: RECONCILE_INTERVAL_MS,
    maxAttempts: 5,
    timeoutMs: RECONCILE_TIMEOUT_MS,
  });
}

export async function runBillingSweep(ctx: JobHandlerContext): Promise<void> {
  const now = new Date();
  // Schedule the next run before doing work so a failed run cannot stop the
  // daily lifecycle chain.
  await scheduleNextSweep();

  // 0a. Cancellations scheduled at period end: finalize locally and make
  // sure the remote subscription is disabled (the deferred job normally does
  // this shortly before period end; this is the backstop).
  const dueCanceled = await db.subscription.findMany({
    where: {
      provider: "paystack",
      status: { in: ["ACTIVE", "TRIALING"] },
      cancelAtPeriodEnd: true,
      currentPeriodEnd: { lt: now },
    },
    orderBy: { updatedAt: "asc" },
    take: 20,
    select: { id: true },
  });
  for (const sub of dueCanceled) {
    try {
      await disableRemotePaystackSubscriptionForLocal(sub.id);
    } catch (err) {
      ctx.log("period-end remote disable failed", { subscriptionId: sub.id, error: String(err).slice(0, 200) });
    }
    await db.subscription.updateMany({
      where: { id: sub.id, cancelAtPeriodEnd: true },
      data: { status: "CANCELED", cancelAtPeriodEnd: false },
    });
  }

  // 0b. Before expiring Paystack rows, ask Paystack for the authoritative
  // state. A delayed renewal webhook must not downgrade a paid workspace.
  const expiredPaystack = await db.subscription.findMany({
    where: {
      provider: "paystack",
      status: "ACTIVE",
      cancelAtPeriodEnd: false,
      currentPeriodEnd: { lt: now },
    },
    orderBy: { updatedAt: "asc" },
    take: 20,
    select: { id: true },
  });
  for (const sub of expiredPaystack) {
    try {
      await syncPaystackSubscription(sub.id);
    } catch (err) {
      ctx.log("expired subscription sync failed", { subscriptionId: sub.id, error: String(err).slice(0, 200) });
    }
  }

  // 1. Expired active periods → PAST_DUE; expired trials → CANCELED.
  const expired = await db.subscription.updateMany({
    where: { status: "ACTIVE", cancelAtPeriodEnd: false, currentPeriodEnd: { lt: now } },
    data: { status: "PAST_DUE" },
  });
  const expiredTrials = await db.subscription.updateMany({
    where: { status: "TRIALING", currentPeriodEnd: { lt: now } },
    data: { status: "CANCELED", cancelAtPeriodEnd: false },
  });

  // 2. Renewal reminders for active, renewing Paystack subscriptions ending soon.
  const soon = new Date(now.getTime() + REMINDER_WINDOW_DAYS * DAY_MS);
  const expiring = await db.subscription.findMany({
    where: {
      provider: "paystack",
      status: "ACTIVE",
      cancelAtPeriodEnd: false,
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

  ctx.log("billing sweep done", {
    expired: expired.count,
    expiredTrials: expiredTrials.count,
    canceledAtPeriodEnd: dueCanceled.length,
    reminders,
    expiring: expiring.length,
  });
}

registerJob("billing_sweep", runBillingSweep);

registerJob("billing_reminder_marker", async (ctx) => {
  ctx.log("renewal reminder recorded");
});

registerJob("billing_disable_subscription", async (ctx) => {
  const subscriptionId = typeof ctx.payload.subscriptionId === "string" ? ctx.payload.subscriptionId : null;
  if (!subscriptionId) {
    ctx.log("disable job missing subscriptionId");
    return;
  }
  const reason = typeof ctx.payload.reason === "string" ? ctx.payload.reason : "";
  if (reason === "user-cancel") {
    const sub = await db.subscription.findUnique({ where: { id: subscriptionId }, select: { cancelAtPeriodEnd: true, currentPeriodEnd: true, status: true } });
    if (!sub || !sub.cancelAtPeriodEnd || !["ACTIVE", "TRIALING"].includes(sub.status)) {
      ctx.log("deferred disable skipped — cancellation resumed or already inactive", { subscriptionId });
      return;
    }
    if (sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() > Date.now()) {
      await disableRemotePaystackSubscriptionForLocal(subscriptionId);
      ctx.log("remote subscription disabled; paid access remains until period end", { subscriptionId });
      return;
    }
  }
  const ok = await disablePaystackSubscriptionForLocal(subscriptionId);
  ctx.log("subscription disable processed", { subscriptionId, ok });
});

export async function runBillingReconcile(ctx: JobHandlerContext): Promise<void> {
  // Keep the reconciliation chain alive even if this run fails or times out.
  await scheduleNextReconcile();

  const config = getPaystackConfig();
  if (!config.checkoutReady) {
    ctx.log("billing reconcile skipped — Paystack secret key not configured");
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
  let failedCheckouts = 0;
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
      if (err instanceof ApiHttpError && !err.retryable) {
        // A permanent mismatch must not occupy the batch forever.
        await db.billingCheckout
          .updateMany({
            where: { id: checkout.id, status: "PENDING" },
            data: { status: "FAILED", failureReason: `Reconcile: ${err.message}`.slice(0, 500) },
          })
          .catch(() => undefined);
        failedCheckouts += 1;
      }
    }
  }

  const candidates = await db.subscription.findMany({
    where: { provider: "paystack", status: { in: ["ACTIVE", "PAST_DUE"] } },
    orderBy: { updatedAt: "asc" },
    take: RECONCILE_SUBSCRIPTION_BATCH,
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
      if (result.synced) {
        synced += 1;
      } else {
        // Rotate failed rows to the back of the updatedAt queue.
        await db.subscription.update({ where: { id: sub.id }, data: { updatedAt: new Date() } }).catch(() => undefined);
      }
    } catch (err) {
      ctx.log("subscription reconcile failed", { subscriptionId: sub.id, error: String(err).slice(0, 200) });
      await db.subscription.update({ where: { id: sub.id }, data: { updatedAt: new Date() } }).catch(() => undefined);
    }
  }

  ctx.log("billing reconcile done", {
    checkedCheckouts: pending.length,
    confirmed,
    abandoned,
    failedCheckouts,
    synced,
  });
}

registerJob("billing_reconcile", runBillingReconcile);

/** Boot-time kick-off: schedule today's sweep if none is pending/completed. */
export async function ensureBillingSweepScheduled(): Promise<void> {
  const key = `billing-sweep-${dayKey()}`;
  const existing = await db.jobRecord.findUnique({ where: { idempotencyKey: key } });
  if (existing && existing.status !== "DEAD") return;
  await enqueue({
    kind: "billing_sweep",
    idempotencyKey: key,
    payload: { scheduledFor: dayKey() },
    maxAttempts: 5,
    timeoutMs: SWEEP_TIMEOUT_MS,
  });
}

/** Boot-time kick-off for Paystack reconciliation (safe when unconfigured). */
export async function ensureBillingReconcileScheduled(): Promise<void> {
  const key = `billing-reconcile-${bucketKey()}`;
  const existing = await db.jobRecord.findUnique({ where: { idempotencyKey: key } });
  if (existing && existing.status !== "DEAD") return;
  await enqueue({
    kind: "billing_reconcile",
    idempotencyKey: key,
    payload: { scheduledFor: new Date(Date.now() + RECONCILE_INTERVAL_MS).toISOString() },
    delayMs: RECONCILE_INTERVAL_MS,
    maxAttempts: 5,
    timeoutMs: RECONCILE_TIMEOUT_MS,
  });
}
