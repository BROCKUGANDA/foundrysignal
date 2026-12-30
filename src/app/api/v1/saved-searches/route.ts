import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { assertPlanAllows } from "@/lib/domain/billing/entitlements";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { z } from "zod";
import { isRecord, tryParseJson } from "@/lib/contracts/guards";

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const searches = await db.savedSearch.findMany({
    where: { workspaceId: ctx.workspaceId },
    orderBy: { createdAt: "desc" },
  });
  const valid = searches.flatMap((s) => {
    const query = tryParseJson<unknown>(s.queryJson);
    if (!isRecord(query)) return [];
    return [{ id: s.id, name: s.name, query, createdAt: s.createdAt.toISOString() }];
  });
  return { payload: ok(valid, requestId) };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const body = await req.json().catch(() => ({}));
  const parsed = z.object({ name: z.string().trim().min(1).max(80), query: z.record(z.string(), z.unknown()) }).parse(body);
  const savedSearchLimit = await assertPlanAllows(ctx, "savedSearches");
  const s = await withWorkspaceLock(ctx.workspaceId, async (tx) => {
    const count = await tx.savedSearch.count({ where: { workspaceId: ctx.workspaceId } });
    if (savedSearchLimit !== -1 && count >= savedSearchLimit) {
      throw new ApiHttpError("PAYMENT_REQUIRED", `Saved-search limit reached: your plan includes ${savedSearchLimit} saved search(es). Upgrade your plan to add more.`, false, { limit: savedSearchLimit, used: count });
    }
    return tx.savedSearch.create({
      data: { workspaceId: ctx.workspaceId, name: parsed.name, queryJson: JSON.stringify(parsed.query) },
    });
  });
  return { payload: ok({ id: s.id }, requestId), status: 201 };
});

export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const id = req.nextUrl.searchParams.get("id");
  if (!id) throw new ApiHttpError("BAD_REQUEST", "Missing id.", false);
  const s = await db.savedSearch.findUnique({ where: { id } });
  if (!s) throw new ApiHttpError("NOT_FOUND", "Saved search not found.", false);
  if (s.workspaceId !== ctx.workspaceId) throw new ApiHttpError("FORBIDDEN", "Cross-tenant access denied.", false);
  await db.savedSearch.delete({ where: { id } });
  return { payload: ok({ deleted: true }, requestId) };
});
