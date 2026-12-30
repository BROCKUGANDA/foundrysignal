import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { WORKSPACE_ROLE_VALUES } from "@/lib/domain/workspaces/invitations";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";

const PatchSchema = z.object({
  role: z.enum(WORKSPACE_ROLE_VALUES),
});

/**
 * Changes a member's workspace role in the active workspace.
 * - Caller must be OWNER or ADMIN of that workspace.
 * - OWNER may assign any role (subject to the last-OWNER guard).
 * - ADMIN may only manage members whose current role is ANALYST or VIEWER,
 *   and may only assign ANALYST or VIEWER — no escalation above caller rank.
 * - The workspace must always retain at least one OWNER.
 */
export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const parts = req.nextUrl.pathname.split("/");
  const workspaceId = parts[4];
  const memberId = parts[6];
  if (!workspaceId || !memberId) {
    throw new ApiHttpError("VALIDATION_FAILED", "Workspace id and member id are required.", false);
  }
  if (workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("FORBIDDEN", "Resource belongs to a different workspace.", false);
  }
  requireWorkspaceRole(ctx, "ADMIN");
  await requireEntitlement(ctx, "rolePermissions", "Team roles and invitations require the Team plan.");

  const parsed = PatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "Role must be one of OWNER|ADMIN|ANALYST|VIEWER.", false);
  }
  const next = parsed.data.role;

  const { updated, previousRole } = await withWorkspaceLock(workspaceId, async (tx) => {
    const membership = await tx.membership.findUnique({ where: { id: memberId } });
    if (!membership || membership.workspaceId !== workspaceId) {
      throw new ApiHttpError("NOT_FOUND", "Membership not found.", false);
    }
    if (ctx.workspaceRole === "ADMIN") {
      if (membership.role !== "ANALYST" && membership.role !== "VIEWER") {
        throw new ApiHttpError("FORBIDDEN", "ADMIN can only manage ANALYST/VIEWER memberships.", false);
      }
      if (next !== "ANALYST" && next !== "VIEWER") {
        throw new ApiHttpError("FORBIDDEN", "ADMIN can only assign the ANALYST or VIEWER role.", false);
      }
    }
    if (membership.role === "OWNER" && next !== "OWNER") {
      const owners = await tx.membership.count({ where: { workspaceId, role: "OWNER" } });
      if (owners <= 1) {
        throw new ApiHttpError("CONFLICT", "Refusing to demote the last OWNER of this workspace.", false);
      }
    }
    const row = await tx.membership.update({ where: { id: membership.id }, data: { role: next } });
    return { updated: row, previousRole: membership.role };
  });

  await recordAudit({
    actorId: ctx.userId,
    workspaceId,
    action: "WORKSPACE_MEMBERSHIP_ROLE",
    targetType: "MEMBERSHIP",
    targetId: updated.id,
    summary: `Membership role changed ${previousRole} → ${next}`,
    metadata: { workspaceId, userId: updated.userId, from: previousRole, to: next },
  });

  return { payload: ok({ id: updated.id, userId: updated.userId, workspaceId: updated.workspaceId, role: updated.role }, requestId) };
});

/**
 * Removes a workspace member. A member may leave their own workspace; removing
 * someone else requires ADMIN+ (and Team rolePermissions). The last OWNER can
 * never be removed, and leaving the only workspace is blocked.
 */
export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const parts = req.nextUrl.pathname.split("/").filter(Boolean);
  // /api/v1/workspaces/{id}/memberships/{memberId}
  const workspaceId = parts[3];
  const memberId = parts[5];
  if (!workspaceId || !memberId) {
    throw new ApiHttpError("VALIDATION_FAILED", "Workspace id and member id are required.", false);
  }
  if (workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("FORBIDDEN", "Resource belongs to a different workspace.", false);
  }
  const preliminary = await db.membership.findUnique({ where: { id: memberId } });
  if (!preliminary || preliminary.workspaceId !== workspaceId) {
    throw new ApiHttpError("NOT_FOUND", "Membership not found.", false);
  }
  const isSelf = preliminary.userId === ctx.userId;
  if (!isSelf) {
    requireWorkspaceRole(ctx, "ADMIN");
    await requireEntitlement(ctx, "rolePermissions", "Team roles and removal require the Team plan.");
  }

  const outcome = await withWorkspaceLock(workspaceId, async (tx) => {
    const membership = await tx.membership.findUnique({ where: { id: memberId } });
    if (!membership || membership.workspaceId !== workspaceId) {
      throw new ApiHttpError("NOT_FOUND", "Membership not found.", false);
    }
    if (!isSelf && ctx.workspaceRole === "ADMIN" && membership.role !== "ANALYST" && membership.role !== "VIEWER") {
      throw new ApiHttpError("FORBIDDEN", "ADMIN can only remove ANALYST/VIEWER memberships.", false);
    }
    if (membership.role === "OWNER") {
      const owners = await tx.membership.count({ where: { workspaceId, role: "OWNER" } });
      if (owners <= 1) {
        throw new ApiHttpError("CONFLICT", "Refusing to remove the last OWNER of this workspace. Transfer ownership first.", false);
      }
    }
    let nextWorkspaceId: string | null = null;
    if (isSelf) {
      const other = await tx.membership.findFirst({
        where: { userId: ctx.userId, NOT: { id: membership.id } },
        orderBy: { createdAt: "asc" },
        select: { workspaceId: true },
      });
      if (!other) {
        throw new ApiHttpError("CONFLICT", "You cannot leave your only workspace.", false);
      }
      nextWorkspaceId = other.workspaceId;
    }
    await tx.membership.delete({ where: { id: membership.id } });
    if (isSelf && nextWorkspaceId) {
      await tx.session.updateMany({
        where: { id: ctx.session.sessionId },
        data: { activeWsId: nextWorkspaceId },
      });
    }
    return { removedUserId: membership.userId, role: membership.role, nextWorkspaceId };
  });

  await recordAudit({
    actorId: ctx.userId,
    workspaceId,
    action: isSelf ? "WORKSPACE_LEAVE" : "WORKSPACE_MEMBERSHIP_REMOVE",
    targetType: "MEMBERSHIP",
    targetId: memberId,
    summary: isSelf ? "Member left the workspace" : `Member removed (${outcome.role})`,
    metadata: { workspaceId, userId: outcome.removedUserId, role: outcome.role, self: isSelf },
  });

  return {
    payload: ok(
      { removed: true, self: isSelf, userId: outcome.removedUserId, nextWorkspaceId: outcome.nextWorkspaceId },
      requestId,
    ),
  };
});
