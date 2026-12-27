import { handler, ok } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { currentPlan } from "@/lib/domain/billing/entitlements";
import { getUsageSummary } from "@/lib/domain/billing/usage";

/** Effective plan, entitlements and live usage for the caller's workspace. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const plan = await currentPlan(ctx.workspaceId);
  const usage = await getUsageSummary(ctx.workspaceId, plan.entitlements);
  return {
    payload: ok({ plan, entitlements: plan.entitlements, usage }, requestId),
  };
});
