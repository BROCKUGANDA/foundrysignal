import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { assertPlanAllows } from "@/lib/domain/billing/entitlements";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { resolveVentureAccess } from "@/lib/domain/ventures/access";
import { z } from "zod";

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const watchlists = await db.watchlist.findMany({
    where: { workspaceId: ctx.workspaceId },
    include: { items: { include: { venture: { select: { id: true, slug: true, name: true, category: true, status: true, visibility: true, workspaceId: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  const visible: typeof watchlists = [];
  for (const w of watchlists) {
    const items: (typeof watchlists)[number]["items"] = [];
    for (const i of w.items) {
      if ((await resolveVentureAccess(ctx, i.venture)) !== "NONE") items.push(i);
    }
    visible.push({ ...w, items });
  }
  return {
    payload: ok(
      visible.map((w) => ({
        id: w.id,
        name: w.name,
        createdAt: w.createdAt.toISOString(),
        items: w.items.map((i) => ({ ventureId: i.venture.id, slug: i.venture.slug, name: i.venture.name, category: i.venture.category, note: i.note, addedAt: i.createdAt.toISOString() })),
      })),
      requestId
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const body = await req.json().catch(() => ({}));
  const parsed = z.object({ name: z.string().min(1).max(80) }).parse(body);
  const watchlistLimit = await assertPlanAllows(ctx, "watchlists");
  const wl = await withWorkspaceLock(ctx.workspaceId, async (tx) => {
    const count = await tx.watchlist.count({ where: { workspaceId: ctx.workspaceId } });
    if (watchlistLimit !== -1 && count >= watchlistLimit) {
      throw new ApiHttpError("PAYMENT_REQUIRED", `Watchlist limit reached: your plan includes ${watchlistLimit} watchlist(s). Upgrade your plan to add more.`, false, { limit: watchlistLimit, used: count });
    }
    return tx.watchlist.create({ data: { workspaceId: ctx.workspaceId, name: parsed.name } });
  });
  return { payload: ok({ id: wl.id, name: wl.name }, requestId), status: 201 };
});

export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const id = req.nextUrl.searchParams.get("id");
  if (!id) throw new ApiHttpError("BAD_REQUEST", "Missing watchlist id.", false);
  const wl = await db.watchlist.findUnique({ where: { id } });
  if (!wl) throw new ApiHttpError("NOT_FOUND", "Watchlist not found.", false);
  if (wl.workspaceId !== ctx.workspaceId) throw new ApiHttpError("FORBIDDEN", "Cross-tenant access denied.", false);
  await db.watchlist.delete({ where: { id } });
  return { payload: ok({ deleted: true }, requestId) };
});
