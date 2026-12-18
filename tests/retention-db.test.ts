// Retention sweeper against the real database: expired/old operational rows
// are removed, recent rows and research records are never touched.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";

const { db } = await import("@/lib/db");
const { emailHash } = await import("@/lib/auth/session");
const { runRetentionSweep, DEFAULT_RETENTION } = await import("@/lib/jobs/retention");
const { enqueue } = await import("@/lib/jobs/queue");

const suffix = randomBytes(6).toString("hex");
const email = `retention-${suffix}@test.invalid`;
let userId = "";
let oldSessionId = "";
let freshSessionId = "";
let oldJobId = "";
let freshJobId = "";
const oauthIds: string[] = [];

beforeAll(async () => {
  const user = await db.user.create({ data: { email, emailHash: emailHash(email), passwordHash: "x" } });
  userId = user.id;
  const oldSession = await db.session.create({
    data: { userId, tokenHash: `retention-old-${suffix}`, expiresAt: new Date(Date.now() - 1000) },
  });
  oldSessionId = oldSession.id;
  const freshSession = await db.session.create({
    data: { userId, tokenHash: `retention-fresh-${suffix}`, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  freshSessionId = freshSession.id;

  oldJobId = await enqueue({ kind: `retention_old_${suffix}`, idempotencyKey: `retention-old-${suffix}`, payload: {} });
  freshJobId = await enqueue({ kind: `retention_fresh_${suffix}`, idempotencyKey: `retention-fresh-${suffix}`, payload: {} });
  const twentyDaysAgo = new Date(Date.now() - 20 * 86_400_000);
  await db.jobRecord.update({ where: { id: oldJobId }, data: { status: "COMPLETED", finishedAt: twentyDaysAgo } });
  await db.jobRecord.update({ where: { id: freshJobId }, data: { status: "COMPLETED", finishedAt: new Date() } });

  const expiredState = await db.oAuthState.create({
    data: { stateHash: `retention-${suffix}`, provider: "SSO", codeVerifier: "v", expires: new Date(Date.now() - 3 * 3600_000) },
  });
  oauthIds.push(expiredState.id);
});

afterAll(async () => {
  await db.rateLimitBucket.deleteMany({ where: { key: { startsWith: `retention-${suffix}` } } });
  await db.jobRecord.deleteMany({ where: { id: { in: [oldJobId, freshJobId] } } });
  await db.session.deleteMany({ where: { userId } });
  await db.user.deleteMany({ where: { id: userId } });
  await db.$disconnect();
});

describe("retention sweep", () => {
  test("removes expired/old operational rows and keeps recent ones", async () => {
    await db.rateLimitBucket.create({
      data: { key: `retention-${suffix}`, count: 1, windowStart: new Date(Date.now() - 3600_000), expiresAt: new Date(Date.now() - 1000) },
    });

    const result = await runRetentionSweep();

    expect(result.sessions).toBeGreaterThanOrEqual(1);
    expect(result.jobRecords).toBeGreaterThanOrEqual(1);
    expect(result.rateLimitBuckets).toBeGreaterThanOrEqual(1);
    expect(result.oauthStates).toBeGreaterThanOrEqual(1);

    expect(await db.session.findUnique({ where: { id: oldSessionId } })).toBeNull();
    expect(await db.session.findUnique({ where: { id: freshSessionId } })).not.toBeNull();
    expect(await db.jobRecord.findUnique({ where: { id: oldJobId } })).toBeNull();
    expect(await db.jobRecord.findUnique({ where: { id: freshJobId } })).not.toBeNull();
  });

  test("never deletes research records or audit events", async () => {
    const before = {
      evidence: await db.evidenceSource.count(),
      reports: await db.researchReport.count(),
      audits: await db.auditEvent.count(),
    };
    await runRetentionSweep(new Date(), DEFAULT_RETENTION);
    expect(await db.evidenceSource.count()).toBe(before.evidence);
    expect(await db.researchReport.count()).toBe(before.reports);
    expect(await db.auditEvent.count()).toBe(before.audits);
  });

  test("the policy is explicit and bounded", () => {
    expect(DEFAULT_RETENTION.jobRecordDays).toBeGreaterThan(0);
    expect(DEFAULT_RETENTION.apiUsageDays).toBeGreaterThan(DEFAULT_RETENTION.jobRecordDays);
  });
});
