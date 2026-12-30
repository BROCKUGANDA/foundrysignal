import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { cancelSubscriptionAtPeriodEnd, getWorkspaceSubscription, resumeSubscription } from "@/lib/domain/billing/paystack";
import { z } from "zod";

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "VIEWER");
  const subscription = await getWorkspaceSubscription(ctx.workspaceId);
  return { payload: ok({ subscription }, requestId) };
});

const ActionSchema = z.object({ action: z.enum(["cancel", "resume"]) });

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const body = ActionSchema.parse(await req.json().catch(() => ({})));
  const result =
    body.action === "cancel"
      ? await cancelSubscriptionAtPeriodEnd(ctx)
      : await resumeSubscription(ctx);
  return { payload: ok({ action: body.action, ...result }, requestId) };
});
