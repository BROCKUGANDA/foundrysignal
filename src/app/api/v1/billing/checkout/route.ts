import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { z } from "zod";
import { db } from "@/lib/db";
import { initializeCheckout } from "@/lib/domain/billing/paystack";
import { publicRequestOrigin, resolveAllowedOrigin } from "@/lib/domain/billing/origin";

// Financial actions require workspace ADMIN+ (F-10): a VIEWER must never be
// able to start a purchase for the workspace.
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");

  const body = z
    .object({ planCode: z.string().min(2).max(32) })
    .parse(await req.json().catch(() => ({})));
  const user = await db.user.findUnique({ where: { id: ctx.userId }, select: { email: true } });
  if (!user) throw new ApiHttpError("NOT_FOUND", "Account not found.", false);

  const origin = resolveAllowedOrigin(req.headers.get("origin"), publicRequestOrigin(req));
  const checkout = await initializeCheckout({
    workspaceId: ctx.workspaceId,
    userId: ctx.userId,
    email: user.email,
    planCode: body.planCode.trim().toUpperCase(),
    origin,
  });

  return { payload: ok(checkout, requestId), status: 200 };
});
