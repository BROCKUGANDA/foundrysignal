import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { createManageLink } from "@/lib/domain/billing/paystack";
import { publicRequestOrigin, resolveAllowedOrigin } from "@/lib/domain/billing/origin";

/** Hosted Paystack subscription management link (card update / cancellation). */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  // Validate the caller origin even though Paystack owns the hosted page.
  resolveAllowedOrigin(req.headers.get("origin"), publicRequestOrigin(req));
  const result = await createManageLink(ctx.workspaceId);
  return { payload: ok({ url: result.url }, requestId), status: 200 };
});
