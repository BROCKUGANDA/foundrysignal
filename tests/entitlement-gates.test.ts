// Entitlement enforcement at the domain boundary: plan gates, dossier access
// and workspace visibility. Real DB; all rows cleaned up.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import type { AuthContext } from "@/lib/auth/context";
import { ensurePlans } from "@/lib/domain/billing/plans";
import { getEntitlements, planLimit, requireEntitlement } from "@/lib/domain/billing/entitlements";
import { assertSeatAvailable } from "@/lib/domain/workspaces/seats";
import { assertVentureVisible, resolveVentureAccess } from "@/lib/domain/ventures/access";

const suffix = randomBytes(6).toString("hex");
const createdUserIds: string[] = [];
const createdWorkspaceIds: string[] = [];
const createdVentureIds: string[] = [];
let ownerId = "";
let workspaceId = "";
let otherWorkspaceId = "";

function ctxFor(wsId: string, userId = ownerId): AuthContext {
  return {
    session: { userId, issuedAt: 0, activeWsId: wsId } as unknown as AuthContext["session"],
    userId,
    platformRole: "USER",
    workspaceId: wsId,
    workspaceRole: "OWNER",
  };
}

async function makeUser(tag: string) {
  const user = await db.user.create({
    data: {
      email: `gate-${tag}-${suffix}@test.local`,
      emailHash: `gate-${tag}-${suffix}`,
      name: tag,
      passwordHash: "x",
      emailVerifiedAt: new Date(),
    },
  });
  createdUserIds.push(user.id);
  return user;
}

async function makeWorkspace(tag: string) {
  const ws = await db.workspace.create({ data: { name: `gate-${tag}-${suffix}`, slug: `gate-${tag}-${suffix}` } });
  createdWorkspaceIds.push(ws.id);
  return ws;
}

async function subscribeTeam(wsId: string, code: "TEAM" | "ENTERPRISE" = "TEAM") {
  const plan = await db.plan.findUnique({ where: { code } });
  if (!plan) throw new Error(`${code} plan missing`);
  await db.subscription.create({
    data: { workspaceId: wsId, planId: plan.id, status: "ACTIVE", provider: "paystack", providerRef: `gate-${wsId}` },
  });
}

beforeAll(async () => {
  await ensurePlans();
  const owner = await makeUser("owner");
  ownerId = owner.id;
  const ws = await makeWorkspace("main");
  workspaceId = ws.id;
  await db.membership.create({ data: { workspaceId, userId: ownerId, role: "OWNER" } });
  const other = await makeWorkspace("other");
  otherWorkspaceId = other.id;
});

afterAll(async () => {
  await db.venture.deleteMany({ where: { id: { in: createdVentureIds } } });
  await db.subscription.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.membership.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } });
  await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await db.$disconnect();
});

describe("plan entitlement gates", () => {
  test("Explorer denies paid features with 402", async () => {
    const ctx = ctxFor(workspaceId);
    const ent = await getEntitlements(workspaceId);
    expect(ent.alerts).toBe(false);
    expect(planLimit(ent, "ventureRegistrations")).toBe(10);
    await expect(requireEntitlement(ctx, "alerts")).rejects.toMatchObject({ code: "PAYMENT_REQUIRED" });
    await expect(requireEntitlement(ctx, "researchRooms")).rejects.toMatchObject({ code: "PAYMENT_REQUIRED" });
  });

  test("Team grants rooms, roles, audit exports and API access", async () => {
    const ws = await makeWorkspace("team");
    await subscribeTeam(ws.id);
    const ctx = ctxFor(ws.id);
    const ent = await getEntitlements(ws.id);
    expect(ent.researchRooms).toBe(true);
    expect(ent.rolePermissions).toBe(true);
    expect(ent.auditExports).toBe(true);
    expect(ent.apiAccess).toBe(true);
    expect(planLimit(ent, "seats")).toBe(5);
    await expect(requireEntitlement(ctx, "researchRooms")).resolves.toBeUndefined();
  });

  test("seat cap is enforced under the workspace lock helper", async () => {
    const ws = await makeWorkspace("seats");
    await subscribeTeam(ws.id);
    const owner = await makeUser("seat-owner");
    await db.membership.create({ data: { workspaceId: ws.id, userId: owner.id, role: "OWNER" } });
    for (let i = 0; i < 4; i += 1) {
      const member = await makeUser(`seat-${i}`);
      await db.membership.create({ data: { workspaceId: ws.id, userId: member.id, role: "VIEWER" } });
    }
    await expect(
      db.$transaction(async (tx) => assertSeatAvailable(tx, ws.id)),
    ).rejects.toMatchObject({ code: "PAYMENT_REQUIRED" });
  });
});

describe("venture visibility and dossier access", () => {
  test("public ventures are visible to guests; private ones only to FULL-plan owners", async () => {
    const pub = await db.venture.create({
      data: { name: "Public Gate", slug: `public-gate-${suffix}`, category: "OTHER", visibility: "PUBLIC" },
    });
    const priv = await db.venture.create({
      data: { name: "Private Gate", slug: `private-gate-${suffix}`, category: "OTHER", visibility: "WORKSPACE", workspaceId },
    });
    createdVentureIds.push(pub.id, priv.id);

    expect(await resolveVentureAccess(null, pub)).toBe("PUBLIC");
    expect(await resolveVentureAccess(null, priv)).toBe("NONE");
    // Explorer workspace does not have FULL dossier access.
    expect(await resolveVentureAccess({ workspaceId }, priv)).toBe("NONE");
    expect(await resolveVentureAccess({ workspaceId: otherWorkspaceId }, priv)).toBe("NONE");

    await subscribeTeam(workspaceId);
    expect(await resolveVentureAccess({ workspaceId }, pub)).toBe("FULL");
    expect(await resolveVentureAccess({ workspaceId }, priv)).toBe("FULL");
    expect(await resolveVentureAccess({ workspaceId: otherWorkspaceId }, priv)).toBe("NONE");
    await expect(assertVentureVisible(null, priv)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
