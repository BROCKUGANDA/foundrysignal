import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";

/** Revoke one API key: DELETE /api/v1/dev/keys/{id}. Idempotent on an already-revoked key. */
export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const id = req.nextUrl.pathname.split("/")[5]; // /api/v1/dev/keys/{id}
  const key = id ? await db.apiKey.findUnique({ where: { id } }) : null;
  if (!key || key.workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("NOT_FOUND", "API key not found.", false);
  }
  if (!key.revokedAt) {
    await db.apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
    await recordAudit({
      actorId: ctx.userId,
      workspaceId: ctx.workspaceId,
      action: "API_KEY_REVOKED",
      targetType: "ApiKey",
      targetId: key.id,
      summary: `API key "${key.name}" revoked`,
    });
  }
  return { payload: ok({ id: key.id, revoked: true }, requestId) };
});
