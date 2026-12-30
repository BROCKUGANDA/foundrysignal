import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";

const PatchSchema = z.object({ name: z.string().trim().min(1).max(80) });

/** Renames a workspace watchlist. */
export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[3];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Watchlist id required.", false);
  const parsed = PatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) throw new ApiHttpError("VALIDATION_FAILED", "Watchlist name must be 1-80 characters.", false);
  const wl = await db.watchlist.findUnique({ where: { id } });
  if (!wl || wl.workspaceId !== ctx.workspaceId) throw new ApiHttpError("NOT_FOUND", "Watchlist not found.", false);
  const updated = await db.watchlist.update({ where: { id: wl.id }, data: { name: parsed.data.name } });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "WATCHLIST_RENAME",
    targetType: "Watchlist",
    targetId: updated.id,
    summary: `Watchlist renamed to "${updated.name}"`,
  });
  return { payload: ok({ id: updated.id, name: updated.name }, requestId) };
});
