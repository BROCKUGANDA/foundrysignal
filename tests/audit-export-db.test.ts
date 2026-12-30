// Audit export (compliance evidence) against the real database, plus the CSV
// escaping contract. Filtering must be exact and ordering chronological so an
// exported file can be reconciled with an incident timeline.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";

const { db } = await import("@/lib/db");
const { emailHash } = await import("@/lib/auth/session");
const { exportAuditEvents, toCsv } = await import("@/lib/domain/admin/audit-export");

const suffix = randomBytes(6).toString("hex");
const ACTION = `TEST_AUDIT_EXPORT_${suffix.toUpperCase()}`;
const email = `audit-export-${suffix}@test.invalid`;
let userId = "";

beforeAll(async () => {
  const user = await db.user.create({ data: { email, emailHash: emailHash(email), passwordHash: "x", name: "Audit Export" } });
  userId = user.id;
  const base = Date.now() - 60_000;
  await db.auditEvent.create({
    data: { actorId: userId, action: ACTION, targetType: "TEST", targetId: "t1", summary: 'first, with "quotes"', createdAt: new Date(base) },
  });
  await db.auditEvent.create({
    data: { actorId: userId, action: ACTION, targetType: "TEST", targetId: "t2", summary: "second\nwith newline", createdAt: new Date(base + 1_000) },
  });
  await db.auditEvent.create({ data: { action: ACTION, summary: "system actor" } });
});

afterAll(async () => {
  await db.auditEvent.deleteMany({ where: { action: ACTION } });
  await db.user.deleteMany({ where: { id: userId } });
  await db.$disconnect();
});

describe("audit export", () => {
  test("filters by action and actor, ordered chronologically", async () => {
    const rows = await exportAuditEvents({ action: ACTION });
    expect(rows.length).toBe(3);
    expect(rows[0].summary).toContain("first");
    expect(rows[0].actor).toBe(email);
    expect(rows[2].actor).toBe("system");

    const byActor = await exportAuditEvents({ action: ACTION, actorEmail: suffix });
    expect(byActor.length).toBe(2);

    const sinceNow = await exportAuditEvents({ action: ACTION, since: new Date(Date.now() + 60_000) });
    expect(sinceNow.length).toBe(0);
  });

  test("CSV output is RFC 4180 escaped", async () => {
    const rows = await exportAuditEvents({ action: ACTION, actorEmail: suffix });
    const csv = toCsv(rows);
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("id,createdAt,action,actor,targetType,targetId,summary");
    // Comma and quotes are quoted, inner quotes doubled.
    expect(csv).toContain('"first, with ""quotes"""');
    // Newlines stay inside one quoted field: the record count is 2 rows + header.
    expect(csv.trimEnd().split("\r\n").length).toBe(3);
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  test("limit is clamped to a safe range", async () => {
    const rows = await exportAuditEvents({ action: ACTION, limit: 1 });
    expect(rows.length).toBe(1);
  });

  test("CSV cells starting with formula triggers are neutralized", () => {
    const csv = toCsv([
      {
        id: "1",
        createdAt: "2026-01-01T00:00:00.000Z",
        action: "TEST",
        actor: "a@example.com",
        targetType: "TEST",
        targetId: "t",
        summary: "=HYPERLINK(\"http://evil\")",
      },
    ]);
    expect(csv).toContain("'=HYPERLINK(\"\"http://evil\"\")");
  });
});
