import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { listWorkspacePayments } from "@/lib/domain/billing/paystack";

/** Payment history/receipts for the caller's workspace (ADMIN+). */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const payments = await listWorkspacePayments(ctx.workspaceId);
  return { payload: ok({ payments }, requestId) };
});
