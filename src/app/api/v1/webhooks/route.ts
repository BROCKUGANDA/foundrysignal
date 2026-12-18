import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { generateWebhookSecret, WEBHOOK_EVENT_KINDS } from "@/lib/domain/webhooks/service";
import { z } from "zod";

/**
 * Workspace webhook endpoints. Admin-only for mutations; the signing secret is
 * returned once on creation and never again. Every delivery goes through the
 * SSRF-safe pinned fetch, so an endpoint can never reach loopback, link-local
 * or cloud-metadata addresses (validated per hop at delivery time).
 */

const CreateEndpointSchema = z.object({
  url: z.string().url().max(500),
  description: z.string().max(200).optional(),
  eventKinds: z.array(z.enum(WEBHOOK_EVENT_KINDS)).default([]),
});

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const endpoints = await db.webhookEndpoint.findMany({
    where: { workspaceId: ctx.workspaceId },
    orderBy: { createdAt: "desc" },
    include: { deliveries: { orderBy: { createdAt: "desc" }, take: 5, select: { id: true, eventKind: true, status: true, attempts: true, responseStatus: true, createdAt: true } } },
  });
  return {
    payload: ok(
      endpoints.map((e) => ({
        id: e.id,
        url: e.url,
        description: e.description,
        eventKinds: JSON.parse(e.eventKinds || "[]"),
        active: e.active,
        failureCount: e.failureCount,
        lastSuccessAt: e.lastSuccessAt?.toISOString() ?? null,
        lastFailureAt: e.lastFailureAt?.toISOString() ?? null,
        createdAt: e.createdAt.toISOString(),
        recentDeliveries: e.deliveries.map((d) => ({ ...d, createdAt: d.createdAt.toISOString() })),
      })),
      requestId
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const parsed = CreateEndpointSchema.parse(await req.json().catch(() => ({})));
  const count = await db.webhookEndpoint.count({ where: { workspaceId: ctx.workspaceId } });
  if (count >= 20) throw new ApiHttpError("CONFLICT", "This workspace already has 20 webhook endpoints.", false);
  const secret = generateWebhookSecret();
  const endpoint = await db.webhookEndpoint.create({
    data: {
      workspaceId: ctx.workspaceId,
      url: parsed.url,
      description: parsed.description,
      secret,
      eventKinds: JSON.stringify(parsed.eventKinds),
    },
  });
  await recordAudit({
    actorId: ctx.userId,
    action: "WEBHOOK_ENDPOINT_CREATED",
    targetType: "WebhookEndpoint",
    targetId: endpoint.id,
    summary: `Webhook endpoint ${parsed.url} registered`,
  });
  // secret is shown once; the API never returns it again
  return { payload: ok({ id: endpoint.id, url: endpoint.url, secret, eventKinds: parsed.eventKinds }, requestId), status: 201 };
});
