import { apiHandler, ok, ApiHttpError } from "@/lib/contracts/http";
import { hasScope } from "@/lib/api/auth";
import { listVentures } from "@/lib/domain/ventures/service";
import { parseVentureQuery } from "@/lib/contracts/venture-query";

/**
 * Developer API: venture discovery. Same filters and pagination as the app
 * (cursor is an opaque offset string), read-only, scope `read:ventures`.
 */
export const GET = apiHandler(async ({ req, requestId, api }) => {
  if (!hasScope(api.scopes, "read:ventures")) {
    throw new ApiHttpError("FORBIDDEN", "API key lacks the read:ventures scope.", false);
  }
  const result = await listVentures(parseVentureQuery(req.nextUrl.searchParams));
  return { payload: ok(result, requestId, result.nextCursor ? String(result.nextCursor) : undefined) };
});
