import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { getSeatUsage } from "@/lib/domain/workspaces/seats";

/** GET /api/v1/workspaces/{id}/seats - seat usage for the active workspace. */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/")[4];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Workspace id required.", false);
  if (id !== ctx.workspaceId) {
    throw new ApiHttpError("FORBIDDEN", "Resource belongs to a different workspace.", false);
  }
  return { payload: ok(await getSeatUsage(ctx), requestId) };
});
