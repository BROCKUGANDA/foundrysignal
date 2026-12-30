import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { getBillingHistory } from "@/lib/domain/billing/paystack";

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "VIEWER");
  const history = await getBillingHistory(ctx.workspaceId);
  return { payload: ok(history, requestId) };
});
