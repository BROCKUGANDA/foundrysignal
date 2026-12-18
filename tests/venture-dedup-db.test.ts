// Venture-level identity dedup against the real database: one normalized
// website maps to exactly one venture. A re-submission returns the canonical
// dossier (existing: true) and attaches only missing identities instead of
// creating a duplicate or crashing on the unique websiteKey constraint.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";

const { db } = await import("@/lib/db");
const { emailHash } = await import("@/lib/auth/session");
const { createVenture } = await import("@/lib/domain/ventures/service");

const suffix = randomBytes(6).toString("hex");
const domain = `venture-dedup-${suffix}.example.com`;
const email = `venture-dedup-${suffix}@test.invalid`;
const jobIds: string[] = [];
const ventureIds: string[] = [];
let userId = "";

beforeAll(async () => {
  const user = await db.user.create({ data: { email, emailHash: emailHash(email), passwordHash: "not-a-real-hash", name: "Dedup Tester" } });
  userId = user.id;
});

afterAll(async () => {
  await db.jobRecord.deleteMany({ where: { id: { in: jobIds } } });
  // Every venture relation is onDelete: Cascade (verified in schema).
  await db.venture.deleteMany({ where: { id: { in: ventureIds } } });
  await db.user.deleteMany({ where: { id: userId } });
  await db.$disconnect();
});

describe("venture identity dedup", () => {
  test("re-submissions resolve to the canonical venture and attach only new identities", async () => {
    const first = await createVenture(
      { name: "Dedup Venture", category: "INFRA", websiteUrl: `https://${domain}` },
      userId,
    );
    expect(first.existing).toBe(false);
    expect(first.jobs.length).toBeGreaterThan(0);
    ventureIds.push(first.ventureId);
    jobIds.push(...first.jobs);

    // Same website, different casing/www plus a new GitHub identity: must not
    // create a second row (previously a 500 on the unique constraint).
    const second = await createVenture(
      {
        name: "Dedup Venture",
        category: "INFRA",
        websiteUrl: `https://www.${domain}`,
        githubOrgUrl: "https://github.com/example-org",
      },
      userId,
    );
    expect(second.existing).toBe(true);
    expect(second.ventureId).toBe(first.ventureId);
    expect(second.identities.map((i) => i.type)).toEqual(["GITHUB_ORG"]);
    jobIds.push(...second.jobs);

    // Nothing new supplied: a pure resolve with no work enqueued.
    const third = await createVenture(
      { name: "Dedup Venture", category: "INFRA", websiteUrl: `https://${domain}` },
      userId,
    );
    expect(third.existing).toBe(true);
    expect(third.identities).toEqual([]);
    expect(third.jobs).toEqual([]);

    expect(await db.venture.count({ where: { websiteKey: domain } })).toBe(1);
  });
});
