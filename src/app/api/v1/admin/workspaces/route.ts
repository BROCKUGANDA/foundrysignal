import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { db } from "@/lib/db";

/** Platform-admin workspace directory for billing grants and support drill-down. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["PLATFORM_ADMIN"]);
  const workspaces = await db.workspace.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      name: true,
      kind: true,
      createdAt: true,
      _count: { select: { memberships: true, ventures: true, researchRuns: true } },
    },
  });
  const ids = workspaces.map((w) => w.id);
  const [subscriptions, plans] = await Promise.all([
    db.subscription.findMany({
      where: { workspaceId: { in: ids } },
      orderBy: { createdAt: "desc" },
      select: { workspaceId: true, planId: true, status: true, cancelAtPeriodEnd: true, currentPeriodEnd: true },
    }),
    db.plan.findMany({ select: { id: true, code: true, name: true } }),
  ]);
  const planById = new Map(plans.map((p) => [p.id, p]));
  const latestSub = new Map<string, (typeof subscriptions)[number]>();
  for (const sub of subscriptions) {
    if (!latestSub.has(sub.workspaceId)) latestSub.set(sub.workspaceId, sub);
  }
  return {
    payload: ok(
      workspaces.map((w) => {
        const sub = latestSub.get(w.id);
        const plan = sub ? planById.get(sub.planId) : null;
        return {
          id: w.id,
          name: w.name,
          kind: w.kind,
          createdAt: w.createdAt.toISOString(),
          members: w._count.memberships,
          ventures: w._count.ventures,
          researchRuns: w._count.researchRuns,
          subscription: sub
            ? { status: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd, currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null }
            : null,
          plan: plan ? { code: plan.code, name: plan.name } : null,
        };
      }),
      requestId,
    ),
  };
});
