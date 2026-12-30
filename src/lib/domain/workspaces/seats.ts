// Seat usage and enforcement for a workspace.
//
// Seats are memberships + pending (unaccepted, unrevoked, unexpired)
// invitations. Enforcement lives in a shared helper called from invitation
// creation/acceptance, SSO JIT and SCIM provisioning under the workspace lock.

import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { assertPlanAllows, currentPlan, getEntitlements, planLimit } from "@/lib/domain/billing/entitlements";
import type { AuthContext } from "@/lib/auth/context";

export interface SeatUsage {
  planCode: string;
  /** -1 means unlimited. */
  limit: number;
  members: number;
  pendingInvitations: number;
  used: number;
  /** null when unlimited. */
  available: number | null;
}

export async function getSeatUsage(ctx: AuthContext): Promise<SeatUsage> {
  const [plan, limit, members, pendingInvitations] = await Promise.all([
    currentPlan(ctx.workspaceId),
    assertPlanAllows(ctx, "seats"),
    db.membership.count({ where: { workspaceId: ctx.workspaceId } }),
    db.membershipInvitation.count({
      where: { workspaceId: ctx.workspaceId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    }),
  ]);
  const used = members + pendingInvitations;
  return {
    planCode: plan.code,
    limit,
    members,
    pendingInvitations,
    used,
    available: limit === -1 ? null : Math.max(limit - used, 0),
  };
}

/** Throws 402 when adding one more member/invitation would exceed the plan seat cap. */
export async function assertSeatAvailable(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  opts?: { excludeInvitationId?: string; excludeEmailHash?: string }
): Promise<{ limit: number; used: number }> {
  const entitlements = await getEntitlements(workspaceId);
  const limit = planLimit(entitlements, "seats");
  if (limit === 0) {
    throw new ApiHttpError("PAYMENT_REQUIRED", "Workspace seats are not included in this plan.", false, { feature: "seats" });
  }
  const pendingWhere: Prisma.MembershipInvitationWhereInput = {
    workspaceId,
    acceptedAt: null,
    revokedAt: null,
    expiresAt: { gt: new Date() },
  };
  if (opts?.excludeInvitationId) pendingWhere.id = { not: opts.excludeInvitationId };
  if (opts?.excludeEmailHash) pendingWhere.emailHash = { not: opts.excludeEmailHash };
  const [members, pendingInvitations] = await Promise.all([
    tx.membership.count({ where: { workspaceId } }),
    tx.membershipInvitation.count({ where: pendingWhere }),
  ]);
  const used = members + pendingInvitations;
  if (limit !== -1 && used >= limit) {
    throw new ApiHttpError(
      "PAYMENT_REQUIRED",
      "Workspace seat limit reached for your plan. Upgrade to invite more members.",
      false,
      { limit, used },
    );
  }
  return { limit, used };
}
