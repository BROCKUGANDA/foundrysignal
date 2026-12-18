// Seat usage for a workspace: memberships + pending invitations against the
// plan's seats entitlement. Read-only; enforcement lives where invites are
// created.

import { db } from "@/lib/db";
import { assertPlanAllows, currentPlan } from "@/lib/domain/billing/entitlements";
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
