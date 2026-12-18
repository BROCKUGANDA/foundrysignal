// Per-key API usage aggregation against the real database, including tenant
// isolation and window clamping.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";

const { db } = await import("@/lib/db");
const { emailHash } = await import("@/lib/auth/session");
const { getApiUsageReport } = await import("@/lib/api/usage");

const suffix = randomBytes(6).toString("hex");
let userId = "";
let workspaceId = "";
let otherWorkspaceId = "";
let keyId = "";

beforeAll(async () => {
  const email = `usage-${suffix}@test.invalid`;
  userId = (await db.user.create({ data: { email, emailHash: emailHash(email), passwordHash: "x" } })).id;
  workspaceId = (await db.workspace.create({ data: { name: `usage-${suffix}`, slug: `usage-${suffix}` } })).id;
  otherWorkspaceId = (await db.workspace.create({ data: { name: `usage-other-${suffix}`, slug: `usage-other-${suffix}` } })).id;
  keyId = (
    await db.apiKey.create({
      data: { userId, workspaceId, name: "primary", prefix: `fs_${suffix}`, keyHash: `usage-key-${suffix}`, scopes: "read:ventures" },
    })
  ).id;
  const otherKey = await db.apiKey.create({
    data: { userId, workspaceId: otherWorkspaceId, name: "other", prefix: `fs_other_${suffix}`, keyHash: `usage-other-${suffix}`, scopes: "read:ventures" },
  });
  const rows = [
    { apiKeyId: keyId, endpoint: "/api/v1/dev/ventures", status: 200 },
    { apiKeyId: keyId, endpoint: "/api/v1/dev/ventures", status: 200 },
    { apiKeyId: keyId, endpoint: "/api/v1/dev/ventures", status: 200 },
    { apiKeyId: keyId, endpoint: "/api/v1/dev/markets", status: 404 },
    { apiKeyId: otherKey.id, endpoint: "/api/v1/dev/ventures", status: 500 },
  ];
  for (const row of rows) await db.apiUsage.create({ data: row });
});

afterAll(async () => {
  await db.apiKey.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
  await db.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
  await db.user.deleteMany({ where: { id: userId } });
  await db.$disconnect();
});

describe("API usage report", () => {
  test("aggregates per key with status classes and top endpoints", async () => {
    const report = await getApiUsageReport(workspaceId, 30);
    expect(report.totalCalls).toBe(4);
    expect(report.keys.length).toBe(1);
    const key = report.keys[0];
    expect(key.totalCalls).toBe(4);
    expect(key.byStatusClass).toEqual({ "2xx": 3, "4xx": 1 });
    expect(key.topEndpoints[0]).toEqual({ endpoint: "/api/v1/dev/ventures", calls: 3 });
  });

  test("is tenant-scoped: another workspace's usage never leaks", async () => {
    const other = await getApiUsageReport(otherWorkspaceId, 30);
    expect(other.totalCalls).toBe(1);
    expect(other.keys[0].byStatusClass).toEqual({ "5xx": 1 });
  });

  test("the window is clamped to 1..90 days", async () => {
    expect((await getApiUsageReport(workspaceId, 0)).windowDays).toBe(30);
    expect((await getApiUsageReport(workspaceId, 1000)).windowDays).toBe(90);
    expect((await getApiUsageReport(workspaceId, 7)).windowDays).toBe(7);
  });
});
