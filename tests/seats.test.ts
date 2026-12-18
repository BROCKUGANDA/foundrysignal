// Seat usage: memberships + pending invitations against the plan's seats
// entitlement, resolved from the real plan catalog.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { AuthContext } from "@/lib/auth/context";

const { db } = await import("@/lib/db");
const { emailHash } = await import("@/lib/auth/session");
const { ensurePlans } = await import("@/lib/domain/billing/plans");
const { getSeatUsage } = await import("@/lib/domain/workspaces/seats");
const { getEntitlements, planLimit } = await import("@/lib/domain/billing/entitlements");

const suffix = randomBytes(6).toString("hex");
let inviterId = "";
let workspaceId = "";

function ctx(): AuthContext {
  return {
    session: { userId: inviterId, issuedAt: 0, activeWsId: workspaceId } as unknown as AuthContext["session"],
    userId: inviterId,
    platformRole: "USER",
    workspaceId,
    workspaceRole: "OWNER",
  };
}

beforeAll(async () => {
  await ensurePlans();
  const email = `seats-${suffix}@test.invalid`;
  const inviter = await db.user.create({ data: { email, emailHash: emailHash(email), passwordHash: "x" } });
  inviterId = inviter.id;
  const ws = await db.workspace.create({ data: { name: `seats-${suffix}`, slug: `seats-${suffix}` } });
  workspaceId = ws.id;
  await db.membership.create({ data: { workspaceId, userId: inviterId, role: "OWNER" } });
  await db.membershipInvitation.create({
    data: {
      workspaceId,
      email: `invitee-${suffix}@test.invalid`,
      emailHash: emailHash(`invitee-${suffix}@test.invalid`),
      role: "ANALYST",
      tokenHash: `seat-invite-${suffix}`,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdById: inviterId,
    },
  });
});

afterAll(async () => {
  await db.membershipInvitation.deleteMany({ where: { workspaceId } });
  await db.subscription.deleteMany({ where: { workspaceId } });
  await db.membership.deleteMany({ where: { workspaceId } });
  await db.workspace.deleteMany({ where: { id: workspaceId } });
  await db.user.deleteMany({ where: { id: inviterId } });
  await db.$disconnect();
});

describe("seat usage", () => {
  test("counts members + pending invitations against the plan limit", async () => {
    const usage = await getSeatUsage(ctx());
    const entitlements = await getEntitlements(workspaceId);
    expect(usage.planCode).toBe("EXPLORER");
    expect(usage.members).toBe(1);
    expect(usage.pendingInvitations).toBe(1);
    expect(usage.used).toBe(2);
    expect(usage.limit).toBe(planLimit(entitlements, "seats"));
    expect(usage.available).toBe(Math.max(usage.limit - 2, 0));
  });

  test("a paid plan raises the limit and availability follows it", async () => {
    const plan = await db.plan.findFirst({ where: { code: "TEAM" } });
    if (!plan) throw new Error("TEAM plan missing");
    const sub = await db.subscription.create({
      data: { workspaceId, planId: plan.id, status: "ACTIVE", provider: "none", providerRef: `seats-${suffix}` },
    });
    const usage = await getSeatUsage(ctx());
    expect(usage.planCode).toBe("TEAM");
    expect(usage.limit).toBeGreaterThanOrEqual(usage.used);
    expect(usage.available).toBe(usage.limit - usage.used);
    await db.subscription.delete({ where: { id: sub.id } });
  });
});
