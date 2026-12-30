import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { requireEntitlement } from "@/lib/domain/billing/entitlements";
import { assertVentureVisible, resolveVentureAccess } from "@/lib/domain/ventures/access";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { z } from "zod";

const MarketMoveThresholdSchema = z.object({
  priceChangePct: z.number().finite().positive().max(1000),
});

const CreateAlertSchema = z
  .object({
    ventureId: z.string().min(1),
    kind: z.enum(["RELEASE_PUBLISHED", "AUTHORITY_CHANGED", "EVIDENCE_CONTRADICTED", "REPO_ACTIVITY", "MARKET_MOVE"]),
    threshold: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "MARKET_MOVE") {
      if (value.threshold !== undefined && !MarketMoveThresholdSchema.safeParse(value.threshold).success) {
        ctx.addIssue({
          code: "custom",
          path: ["threshold"],
          message: "MARKET_MOVE threshold must be { priceChangePct: number > 0 and <= 1000 }.",
        });
      }
    } else if (value.threshold !== undefined) {
      ctx.addIssue({ code: "custom", path: ["threshold"], message: "Thresholds are only supported for MARKET_MOVE alerts." });
    }
  });

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const alerts = await db.alert.findMany({
    where: { workspaceId: ctx.workspaceId },
    include: { venture: { select: { id: true, name: true, slug: true, visibility: true, workspaceId: true } }, events: { orderBy: { createdAt: "desc" }, take: 10 } },
    orderBy: { createdAt: "desc" },
  });
  const visibleAlerts: typeof alerts = [];
  for (const alert of alerts) {
    if ((await resolveVentureAccess(ctx, alert.venture)) !== "NONE") visibleAlerts.push(alert);
  }
  return {
    payload: ok(
      visibleAlerts.map((a) => ({
        id: a.id,
        kind: a.kind,
        active: a.active,
        venture: { name: a.venture.name, slug: a.venture.slug },
        lastEvaluatedAt: a.lastEvaluatedAt?.toISOString() ?? null,
        events: a.events.map((e) => ({ id: e.id, summary: e.summary, createdAt: e.createdAt.toISOString(), readAt: e.readAt?.toISOString() ?? null })),
      })),
      requestId
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const body = await req.json().catch(() => ({}));
  await requireEntitlement(ctx, "alerts");
  const parsed = CreateAlertSchema.parse(body);
  const venture = await db.venture.findUnique({ where: { id: parsed.ventureId } });
  if (!venture) throw new ApiHttpError("NOT_FOUND", "Venture not found.", false);
  await assertVentureVisible(ctx, venture);
  const thresholdJson =
    parsed.kind === "MARKET_MOVE" && parsed.threshold !== undefined
      ? JSON.stringify(MarketMoveThresholdSchema.parse(parsed.threshold))
      : null;
  const alert = await withWorkspaceLock(ctx.workspaceId, async (tx) => {
    const existing = await tx.alert.count({ where: { workspaceId: ctx.workspaceId, ventureId: venture.id, kind: parsed.kind } });
    if (existing > 0) throw new ApiHttpError("CONFLICT", "An alert of this kind already exists for this venture.", false);
    return tx.alert.create({
      data: {
        workspaceId: ctx.workspaceId,
        ventureId: venture.id,
        kind: parsed.kind,
        thresholdJson,
      },
    });
  });
  return { payload: ok({ id: alert.id }, requestId), status: 201 };
});

export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const body = await req.json().catch(() => ({}));
  const parsed = z.object({ id: z.string().min(1), active: z.boolean() }).parse(body);
  const alert = await db.alert.findUnique({ where: { id: parsed.id } });
  if (!alert) throw new ApiHttpError("NOT_FOUND", "Alert not found.", false);
  if (alert.workspaceId !== ctx.workspaceId) throw new ApiHttpError("FORBIDDEN", "Cross-tenant access denied.", false);
  if (parsed.active) await requireEntitlement(ctx, "alerts");
  await db.alert.update({ where: { id: parsed.id }, data: { active: parsed.active } });
  return { payload: ok({ updated: true }, requestId) };
});

export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ANALYST");
  const id = req.nextUrl.searchParams.get("id");
  if (!id) throw new ApiHttpError("BAD_REQUEST", "Missing id.", false);
  const alert = await db.alert.findUnique({ where: { id } });
  if (!alert) throw new ApiHttpError("NOT_FOUND", "Alert not found.", false);
  if (alert.workspaceId !== ctx.workspaceId) throw new ApiHttpError("FORBIDDEN", "Cross-tenant access denied.", false);
  await db.alert.delete({ where: { id } });
  return { payload: ok({ deleted: true }, requestId) };
});
