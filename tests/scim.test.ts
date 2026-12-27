// SCIM 2.0 provisioning against the real database: bearer auth, JIT
// membership, duplicate handling, and deprovisioning that suspends the
// account and revokes its sessions.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { ensurePlans } from "@/lib/domain/billing/plans";

const { db } = await import("@/lib/db");
const scim = await import("@/lib/domain/account/scim");

const suffix = randomBytes(6).toString("hex");
const email = `scim-${suffix}@corp.example`;
const TOKEN = `scim-token-${suffix}`;
const createdUserIds: string[] = [];
let workspaceId = "";

beforeAll(async () => {
  process.env.SCIM_TOKEN = TOKEN;
  process.env.SSO_DEFAULT_ROLE = "ANALYST";
  await ensurePlans();
  const workspace = await db.workspace.create({
    data: { name: `SCIM ${suffix}`, slug: `scim-${suffix}`, kind: "TEAM" },
  });
  workspaceId = workspace.id;
  const plan = await db.plan.findUnique({ where: { code: "ENTERPRISE" } });
  if (!plan) throw new Error("ENTERPRISE plan missing");
  await db.subscription.create({
    data: { workspaceId, planId: plan.id, status: "ACTIVE", provider: "paystack", providerRef: `scim-${suffix}` },
  });
  process.env.SSO_DEFAULT_WORKSPACE_ID = workspaceId;
});

afterAll(async () => {
  delete process.env.SSO_DEFAULT_WORKSPACE_ID;
  delete process.env.SCIM_TOKEN;
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await db.workspace.deleteMany({ where: { id: workspaceId } });
  await db.$disconnect();
});

describe("SCIM auth", () => {
  test("only the exact bearer token is accepted", () => {
    expect(scim.scimAuthorized(`Bearer ${TOKEN}`)).toBe(true);
    expect(scim.scimAuthorized("Bearer wrong")).toBe(false);
    expect(scim.scimAuthorized(null)).toBe(false);
    expect(scim.scimAuthorized(TOKEN)).toBe(false);
  });
});

describe("SCIM Users", () => {
  test("provisions a user into the configured workspace and rejects duplicates", async () => {
    const created = await scim.createScimUser({
      schemas: [scim.SCIM_USER_SCHEMA],
      userName: email,
      name: { givenName: "Scim", familyName: "Tester" },
    });
    expect(created.status).toBe(201);
    expect(created.resource?.userName).toBe(email);
    expect(created.resource?.active).toBe(true);
    const userId = created.resource!.id;
    createdUserIds.push(userId);

    const membership = await db.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    expect(membership?.role).toBe("ANALYST");

    const duplicate = await scim.createScimUser({ userName: email });
    expect(duplicate.status).toBe(409);
  });

  test("lists by userName filter and rejects unsupported filters", async () => {
    const list = await scim.listScimUsers({ filter: `userName eq "${email}"` });
    expect(list.status).toBe(200);
    expect((list.list as { totalResults: number }).totalResults).toBe(1);
    const bad = await scim.listScimUsers({ filter: "emails co \"x\"" });
    expect(bad.status).toBe(400);
  });

  test("deactivation suspends the account and revokes sessions; reactivation restores", async () => {
    const userId = createdUserIds[0];
    await db.session.create({
      data: { userId, tokenHash: `scim-session-${suffix}`, expiresAt: new Date(Date.now() + 86_400_000) },
    });

    const deactivated = await scim.patchScimUser(userId, {
      schemas: [scim.SCIM_PATCH_SCHEMA],
      Operations: [{ op: "replace", path: "active", value: false }],
    });
    expect(deactivated.status).toBe(200);
    expect(deactivated.resource?.active).toBe(false);
    const user = await db.user.findUnique({ where: { id: userId } });
    expect(user?.status).toBe("SUSPENDED");
    const activeSessions = await db.session.count({ where: { userId, revokedAt: null } });
    expect(activeSessions).toBe(0);

    const reactivated = await scim.patchScimUser(userId, {
      Operations: [{ op: "replace", value: { active: true } }],
    });
    expect(reactivated.resource?.active).toBe(true);
    expect((await db.user.findUnique({ where: { id: userId } }))?.status).toBe("ACTIVE");
  });

  test("DELETE deprovisions softly (no research data destruction)", async () => {
    const userId = createdUserIds[0];
    const result = await scim.deleteScimUser(userId);
    expect(result.status).toBe(204);
    const user = await db.user.findUnique({ where: { id: userId } });
    expect(user).not.toBeNull();
    expect(user?.status).toBe("SUSPENDED");
  });

  test("unknown ids are 404 and unsupported patches are 400", async () => {
    expect((await scim.getScimUser("does-not-exist")).status).toBe(404);
    const badPatch = await scim.patchScimUser(createdUserIds[0], {
      Operations: [{ op: "replace", path: "displayName", value: "x" }],
    });
    expect(badPatch.status).toBe(400);
  });
});
