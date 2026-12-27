import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import {
  getPaystackStatus,
  getWorkspaceSubscription,
} from "@/lib/domain/billing/paystack";
import { currentPlan } from "@/lib/domain/billing/entitlements";
import { getUsageSummary } from "@/lib/domain/billing/usage";
import { listActivePlans } from "@/lib/domain/billing/plans";

/**
 * Billing state for the caller's own workspace: purchasable paid plans,
 * effective plan/entitlements/usage, latest subscription, and Paystack
 * configuration. Workspace ADMIN+ only — deployment env names are
 * platform-administrator-only.
 */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const isPlatformAdmin = ctx.platformRole === "PLATFORM_ADMIN" || ctx.platformRole === "MODERATOR";

  const [status, allPlans, subscription, plan] = await Promise.all([
    getPaystackStatus(),
    listActivePlans(),
    getWorkspaceSubscription(ctx.workspaceId),
    currentPlan(ctx.workspaceId),
  ]);
  const usage = await getUsageSummary(ctx.workspaceId, plan.entitlements);
  const plans = allPlans.filter((p) => p.monthlyPriceMicros > 0);
  const configured = status.configured;
  const note = configured
    ? "Paystack checkout is live: hosted checkout, signature-verified webhooks, and monthly renewal."
    : isPlatformAdmin
      ? `Paystack billing is not fully configured. Missing: ${status.missingEnv.join(", ") || "none"}. Unconfigured plans: ${status.unconfiguredPlans.join(", ") || "none"}. Run: bun run billing:paystack:setup`
      : "Paystack checkout is not enabled on this deployment yet.";

  return {
    payload: ok(
      {
        workspace: {
          provider: status.provider,
          configured,
          checkoutReady: status.checkoutReady,
          webhookReady: status.webhookReady,
          currency: status.currency,
          note,
          ...(isPlatformAdmin ? { missingEnv: status.missingEnv, unconfiguredPlans: status.unconfiguredPlans } : {}),
          subscription,
          plan,
          entitlements: plan.entitlements,
          usage,
        },
        plans,
      },
      requestId
    ),
  };
});
