import { handler, ok } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { getApiUsageReport } from "@/lib/api/usage";

/** GET /api/v1/dev/usage?days=30 - metered usage of this workspace's API keys. */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const days = Number(req.nextUrl.searchParams.get("days") ?? "30");
  const report = await getApiUsageReport(ctx.workspaceId, Number.isFinite(days) ? days : 30);
  return { payload: ok(report, requestId) };
});
