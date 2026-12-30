import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";

const PatchWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(120),
});

/** Renames the active workspace. OWNER/ADMIN only. */
export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const parts = req.nextUrl.pathname.split("/").filter(Boolean);
  const workspaceId = parts[3];
  if (!workspaceId) throw new ApiHttpError("VALIDATION_FAILED", "Workspace id required.", false);
  if (workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("FORBIDDEN", "Resource belongs to a different workspace.", false);
  }
  requireWorkspaceRole(ctx, "ADMIN");
  const parsed = PatchWorkspaceSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "Workspace name must be 2-120 characters.", false);
  }
  const updated = await db.workspace.update({
    where: { id: workspaceId },
    data: { name: parsed.data.name },
    select: { id: true, name: true, slug: true, kind: true, updatedAt: true },
  });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId,
    action: "WORKSPACE_RENAME",
    targetType: "WORKSPACE",
    targetId: workspaceId,
    summary: `Workspace renamed to "${updated.name}"`,
  });
  return {
    payload: ok({ workspace: { ...updated, updatedAt: updated.updatedAt.toISOString() } }, requestId),
  };
});
