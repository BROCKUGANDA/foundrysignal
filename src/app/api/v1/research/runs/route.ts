import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { enqueueResearchRun } from "@/lib/domain/research/engine";
import { assertPlanAllows } from "@/lib/domain/billing/entitlements";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { assertVentureVisible } from "@/lib/domain/ventures/access";
import { db } from "@/lib/db";
import { z } from "zod";

const StartRunSchema = z.object({ ventureId: z.string().min(1), question: z.string().min(8).max(500) });

export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const ventureParam = req.nextUrl.searchParams.get("venture")?.trim();
  const runs = await db.researchRun.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      ...(ventureParam ? { venture: { OR: [{ id: ventureParam }, { slug: ventureParam }] } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 30,
    include: {
      venture: { select: { id: true, name: true, slug: true } },
      report: { select: { id: true, title: true, validationStatus: true } },
    },
  });
  return {
    payload: ok(
      runs.map((r) => ({
        id: r.id,
        question: r.question,
        status: r.status,
        failureReason: r.failureReason,
        ventureId: r.ventureId,
        venture: r.venture,
        report: r.report,
        createdAt: r.createdAt.toISOString(),
        finishedAt: r.finishedAt?.toISOString() ?? null,
      })),
      requestId
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const body = await req.json().catch(() => ({}));
  const parsed = StartRunSchema.parse(body);
  const venture = await db.venture.findUnique({ where: { id: parsed.ventureId } });
  if (!venture) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  await assertVentureVisible(ctx, venture);

  const monthlyLimit = await assertPlanAllows(ctx, "researchRunsPerMonth");
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const run = await withWorkspaceLock(ctx.workspaceId, async (tx) => {
    if (monthlyLimit !== -1) {
      const used = await tx.researchRun.count({ where: { workspaceId: ctx.workspaceId, createdAt: { gte: since } } });
      if (used >= monthlyLimit) {
        throw new ApiHttpError(
          "PAYMENT_REQUIRED",
          `Research run limit reached: your plan includes ${monthlyLimit} run(s) per rolling 30 days. Upgrade your plan to run more research.`,
          false,
          { limit: monthlyLimit, used },
        );
      }
    }
    const staleBefore = new Date(Date.now() - 10 * 60_000);
    const running = await tx.researchRun.count({
      where: {
        workspaceId: ctx.workspaceId,
        ventureId: venture.id,
        status: { in: ["QUEUED", "RUNNING"] },
        createdAt: { gte: staleBefore },
      },
    });
    if (running >= 1) {
      throw new ApiHttpError("RATE_LIMITED", "A research run for this venture is already in progress. Wait for it to finish.", true);
    }
    return tx.researchRun.create({
      data: {
        workspaceId: ctx.workspaceId,
        ventureId: venture.id,
        question: parsed.question.slice(0, 500),
        status: "QUEUED",
        userId: ctx.userId,
      },
    });
  });

  try {
    await enqueueResearchRun(run.id);
  } catch {
    await db.researchRun.updateMany({
      where: { id: run.id, status: "QUEUED" },
      data: { status: "FAILED", finishedAt: new Date(), failureReason: "Could not enqueue the research run." },
    }).catch(() => undefined);
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "Could not queue the research run; try again.", true);
  }
  return { payload: ok({ runId: run.id, status: run.status }, requestId), status: 202 };
});
