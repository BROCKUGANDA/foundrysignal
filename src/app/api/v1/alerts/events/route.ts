import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { resolveVentureAccess } from "@/lib/domain/ventures/access";
import { z } from "zod";

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const events = await db.alertEvent.findMany({
    where: { alert: { workspaceId: ctx.workspaceId } },
    include: {
      alert: {
        select: {
          kind: true,
          venture: { select: { id: true, name: true, slug: true, visibility: true, workspaceId: true } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const visible: typeof events = [];
  for (const event of events) {
    if ((await resolveVentureAccess(ctx, event.alert.venture)) !== "NONE") visible.push(event);
  }
  return {
    payload: ok(
      visible.map((e) => ({
        id: e.id,
        kind: e.alert.kind,
        venture: { name: e.alert.venture.name, slug: e.alert.venture.slug },
        summary: e.summary,
        createdAt: e.createdAt.toISOString(),
        read: !!e.readAt,
      })),
      requestId
    ),
  };
});

const MarkReadSchema = z
  .object({
    all: z.boolean().optional(),
    ids: z.array(z.string().min(1)).max(200).optional(),
  })
  .refine((v) => v.all === true || (v.ids?.length ?? 0) > 0, "Provide all:true or a non-empty ids list.");

export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const parsed = MarkReadSchema.parse(await req.json().catch(() => ({})));
  const alerts = await db.alert.findMany({
    where: { workspaceId: ctx.workspaceId },
    select: { id: true, venture: { select: { id: true, visibility: true, workspaceId: true } } },
  });
  const visibleAlertIds: string[] = [];
  for (const alert of alerts) {
    if ((await resolveVentureAccess(ctx, alert.venture)) !== "NONE") visibleAlertIds.push(alert.id);
  }
  if (visibleAlertIds.length === 0) return { payload: ok({ updated: 0 }, requestId) };
  if (parsed.ids) {
    const uniqueIds = [...new Set(parsed.ids)];
    const found = await db.alertEvent.findMany({
      where: { id: { in: uniqueIds }, alertId: { in: visibleAlertIds } },
      select: { id: true },
    });
    if (found.length !== uniqueIds.length) {
      throw new ApiHttpError("NOT_FOUND", "One or more alert events were not found.", false);
    }
  }
  const updated = await db.alertEvent.updateMany({
    where: parsed.all
      ? { alertId: { in: visibleAlertIds }, readAt: null }
      : { id: { in: parsed.ids ?? [] }, alertId: { in: visibleAlertIds }, readAt: null },
    data: { readAt: new Date() },
  });
  return { payload: ok({ updated: updated.count }, requestId) };
});
