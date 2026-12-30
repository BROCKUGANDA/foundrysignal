import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";

const BodySchema = z.object({ workspaceId: z.string().min(1).max(64) });

/** Switches the active workspace for the current session after membership validation. */
export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "workspaceId is required.", false);
  }
  const membership = await db.membership.findUnique({
    where: { workspaceId_userId: { workspaceId: parsed.data.workspaceId, userId: ctx.userId } },
    select: { workspaceId: true, role: true },
  });
  if (!membership) {
    throw new ApiHttpError("FORBIDDEN", "You do not have access to that workspace.", false);
  }
  await db.session.update({
    where: { id: ctx.session.sessionId },
    data: { activeWsId: membership.workspaceId },
  });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: membership.workspaceId,
    action: "WORKSPACE_SWITCH",
    targetType: "WORKSPACE",
    targetId: membership.workspaceId,
    summary: `Active workspace switched to ${membership.workspaceId}`,
  });
  return {
    payload: ok(
      { workspaceId: membership.workspaceId, role: membership.role, activeWorkspaceId: membership.workspaceId },
      requestId,
    ),
  };
});
