// Data retention sweeper.
//
// Enforces the documented retention windows for operational rows. It never
// touches research evidence, claims, reports or audit events - those are the
// product's record of truth and are append-only.
//
// Every deletion is for a row whose purpose has ended:
//   - Session:            expired, revoked, or idle beyond the window
//   - VerificationToken:  expired or already used
//   - OAuthState:         finished handshakes (expired)
//   - RateLimitBucket:    expired windows
//   - JobRecord:          COMPLETED/DEAD beyond the window
//   - WebhookDelivery:    DELIVERED/DEAD beyond the window
//   - ApiUsage:           metering rows beyond the billing window
//
// Idempotent and safe to run repeatedly or concurrently (each step is one
// bounded statement).

import { db } from "@/lib/db";
import { enqueue, registerJob } from "@/lib/jobs/queue";

export interface RetentionPolicy {
  sessionIdleDays: number;
  verificationTokenDays: number;
  oauthStateHours: number;
  jobRecordDays: number;
  webhookDeliveryDays: number;
  apiUsageDays: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = {
  sessionIdleDays: 30,
  verificationTokenDays: 7,
  oauthStateHours: 1,
  jobRecordDays: 14,
  webhookDeliveryDays: 30,
  apiUsageDays: 400,
};

export interface RetentionResult {
  ranAt: string;
  sessions: number;
  verificationTokens: number;
  oauthStates: number;
  rateLimitBuckets: number;
  jobRecords: number;
  webhookDeliveries: number;
  apiUsage: number;
}

export async function runRetentionSweep(
  now: Date = new Date(),
  policy: RetentionPolicy = DEFAULT_RETENTION,
): Promise<RetentionResult> {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000);

  const sessions = await db.session.deleteMany({
    where: {
      OR: [
        { expiresAt: { lt: now } },
        { revokedAt: { not: null } },
        { lastSeenAt: { lt: daysAgo(policy.sessionIdleDays) } },
      ],
    },
  });
  const verificationTokens = await db.verificationToken.deleteMany({
    where: {
      OR: [{ expires: { lt: now } }, { usedAt: { not: null, lt: daysAgo(policy.verificationTokenDays) } }],
    },
  });
  const oauthStates = await db.oAuthState.deleteMany({
    where: { expires: { lt: hoursAgo(policy.oauthStateHours) } },
  });
  const rateLimitBuckets = await db.rateLimitBucket.deleteMany({
    where: { expiresAt: { lt: now } },
  });
  const jobRecords = await db.jobRecord.deleteMany({
    where: { status: { in: ["COMPLETED", "DEAD"] }, finishedAt: { lt: daysAgo(policy.jobRecordDays) } },
  });
  const webhookDeliveries = await db.webhookDelivery.deleteMany({
    where: { status: { in: ["DELIVERED", "DEAD"] }, createdAt: { lt: daysAgo(policy.webhookDeliveryDays) } },
  });
  const apiUsage = await db.apiUsage.deleteMany({
    where: { createdAt: { lt: daysAgo(policy.apiUsageDays) } },
  });

  return {
    ranAt: now.toISOString(),
    sessions: sessions.count,
    verificationTokens: verificationTokens.count,
    oauthStates: oauthStates.count,
    rateLimitBuckets: rateLimitBuckets.count,
    jobRecords: jobRecords.count,
    webhookDeliveries: webhookDeliveries.count,
    apiUsage: apiUsage.count,
  };
}

async function scheduleRetentionSweep(offsetHours = 0): Promise<void> {
  const runAt = new Date(Date.now() + offsetHours * 60 * 60 * 1000);
  const bucket = runAt.toISOString().slice(0, 13);
  await enqueue({
    kind: "retention_sweep",
    idempotencyKey: `retention_sweep:${bucket}`,
    payload: {},
    delayMs: offsetHours > 0 ? Math.max(0, runAt.getTime() - Date.now()) : 0,
    timeoutMs: 5 * 60_000,
    maxAttempts: 2,
  });
}

registerJob("retention_sweep", async (ctx) => {
  await scheduleRetentionSweep(1);
  const result = await runRetentionSweep();
  ctx.log("retention sweep finished", { ...result });
});

/** Schedules the current hourly sweep (idempotent per bucket). */
export async function ensureRetentionScheduled(): Promise<void> {
  await scheduleRetentionSweep(0);
}
