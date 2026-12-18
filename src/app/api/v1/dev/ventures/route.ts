import { apiHandler, ok, ApiHttpError } from "@/lib/contracts/http";
import { hasScope } from "@/lib/api/auth";
import { listVentures } from "@/lib/domain/ventures/service";

/**
 * Developer API: venture discovery. Same filters and pagination as the app
 * (cursor is an opaque offset string), read-only, scope `read:ventures`.
 */
export const GET = apiHandler(async ({ req, requestId, api }) => {
  if (!hasScope(api.scopes, "read:ventures")) {
    throw new ApiHttpError("FORBIDDEN", "API key lacks the read:ventures scope.", false);
  }
  const sp = req.nextUrl.searchParams;
  const limitRaw = sp.get("limit");
  const cursorRaw = sp.get("cursor");
  const result = await listVentures({
    q: sp.get("q") ?? undefined,
    category: sp.get("category") ?? undefined,
    status: sp.get("status") ?? undefined,
    ecosystem: sp.get("ecosystem") ?? undefined,
    hasToken: sp.get("hasToken") === "true",
    hasRepo: sp.get("hasRepo") === "true",
    sort: (sp.get("sort") as "RECENT" | "NAME" | "ACTIVITY" | null) ?? undefined,
    cursor: cursorRaw && /^\d+$/.test(cursorRaw) ? parseInt(cursorRaw, 10) : undefined,
    limit: limitRaw && /^\d+$/.test(limitRaw) ? parseInt(limitRaw, 10) : undefined,
  });
  return { payload: ok(result, requestId, result.nextCursor ? String(result.nextCursor) : undefined) };
});
