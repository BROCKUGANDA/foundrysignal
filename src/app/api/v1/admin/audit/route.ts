import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { db } from "@/lib/db";

/**
 * Platform-admin audit log view. (Export lives at /admin/audit/export.)
 * GET /api/v1/admin/audit?limit=50&action=...&actor=...
 */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["PLATFORM_ADMIN"]);
  const url = req.nextUrl;
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 100), 1), 200);
  const action = url.searchParams.get("action")?.trim() || undefined;
  const actor = url.searchParams.get("actor")?.trim().toLowerCase() || undefined;

  const rows = await db.auditEvent.findMany({
    where: {
      ...(action ? { action: { contains: action, mode: "insensitive" } } : {}),
      ...(actor ? { actor: { email: { contains: actor, mode: "insensitive" } } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { actor: { select: { email: true, id: true } } },
  });

  return {
    payload: ok(
      rows.map((e) => ({
        id: e.id,
        action: e.action,
        summary: e.summary,
        actor: e.actor?.email ?? "system",
        actorId: e.actorId,
        workspaceId: e.workspaceId,
        targetType: e.targetType,
        targetId: e.targetId,
        createdAt: e.createdAt.toISOString(),
      })),
      requestId
    ),
  };
});
