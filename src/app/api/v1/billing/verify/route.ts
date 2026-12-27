import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { z } from "zod";
import { verifyAndSettleCheckout } from "@/lib/domain/billing/paystack";

/** Server-side Paystack verification for a checkout reference. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const body = z
    .object({ reference: z.string().min(4).max(128) })
    .parse(await req.json().catch(() => ({})));

  const result = await verifyAndSettleCheckout({
    workspaceId: ctx.workspaceId,
    reference: body.reference,
  });

  return {
    payload: ok(
      {
        status: result.status,
        reference: result.reference,
        planCode: result.planCode,
        paidAt: result.paidAt,
        note: result.note,
      },
      requestId
    ),
    status: 200,
  };
});
