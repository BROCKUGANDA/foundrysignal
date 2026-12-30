import { handler, ok } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";

/** Member-visible billing notice summary (workspace ANALYST/VIEWER included).
 * Exposes only notice-relevant subscription state and failed-payment reference,
 * never secrets, configuration, amounts or full billing history. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const [sub, failed] = await Promise.all([
    db.subscription.findFirst({
      where: { workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "desc" },
    }),
    db.billingPayment.findFirst({
      where: { workspaceId: ctx.workspaceId, status: "FAILED" },
      orderBy: { createdAt: "desc" },
      select: { reference: true, planCode: true, createdAt: true },
    }),
  ]);
  const plan = sub ? await db.plan.findUnique({ where: { id: sub.planId }, select: { code: true, name: true } }) : null;
  return {
    payload: ok(
      {
        subscription: sub
          ? {
              status: sub.status,
              provider: sub.provider,
              cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
              currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
              plan: plan ? { code: plan.code, name: plan.name } : null,
            }
          : null,
        failedPayment: failed ? { reference: failed.reference, planCode: failed.planCode, createdAt: failed.createdAt.toISOString() } : null,
      },
      requestId,
    ),
  };
});
