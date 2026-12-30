import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { generateWebhookSecret, parseEventKinds, WEBHOOK_EVENT_KINDS } from "@/lib/domain/webhooks/service";
import { withWorkspaceLock } from "@/lib/domain/billing/quota";
import { assertPublicHttpUrl, ProviderError } from "@/lib/providers/framework";
import { getEntitlements, hasPaidIntegrationAccess } from "@/lib/domain/billing/entitlements";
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
    include: { deliveries: { orderBy: { createdAt: "desc" }, take: 5, select: { id: true, eventKind: true, status: true, attempts: true, responseStatus: true, lastError: true, nextAttemptAt: true, createdAt: true } } },
  });
  return {
    payload: ok(
      endpoints.map((e) => ({
        id: e.id,
        url: e.url,
        description: e.description,
        eventKinds: parseEventKinds(e.eventKinds),
        active: e.active,
        disabledAt: e.disabledAt?.toISOString() ?? null,
        failureCount: e.failureCount,
        lastSuccessAt: e.lastSuccessAt?.toISOString() ?? null,
        lastFailureAt: e.lastFailureAt?.toISOString() ?? null,
        createdAt: e.createdAt.toISOString(),
        recentDeliveries: e.deliveries.map((d) => ({
          id: d.id,
          eventKind: d.eventKind,
          status: d.status,
          attempts: d.attempts,
          responseStatus: d.responseStatus,
          lastError: d.lastError,
          nextAttemptAt: d.nextAttemptAt.toISOString(),
          createdAt: d.createdAt.toISOString(),
        })),
      })),
      requestId
    ),
  };
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const entitlements = await getEntitlements(ctx.workspaceId);
  if (!hasPaidIntegrationAccess(entitlements)) {
    throw new ApiHttpError("PAYMENT_REQUIRED", "Outbound webhooks require a plan with API/integration access.", false);
  }
  const parsed = CreateEndpointSchema.parse(await req.json().catch(() => ({})));
  let publicUrl: URL;
  try {
    publicUrl = await assertPublicHttpUrl(parsed.url);
  } catch (err) {
    if (err instanceof ProviderError) {
      throw new ApiHttpError("VALIDATION_FAILED", "Webhook URL must be a public http(s) endpoint without credentials.", false);
    }
    throw err;
  }
  const secret = generateWebhookSecret();
  const endpoint = await withWorkspaceLock(ctx.workspaceId, async (tx) => {
    const count = await tx.webhookEndpoint.count({ where: { workspaceId: ctx.workspaceId } });
    if (count >= 20) throw new ApiHttpError("CONFLICT", "This workspace already has 20 webhook endpoints.", false);
    return tx.webhookEndpoint.create({
      data: {
        workspaceId: ctx.workspaceId,
        url: publicUrl.toString(),
        description: parsed.description,
        secret,
        eventKinds: JSON.stringify(parsed.eventKinds),
      },
    });
  });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "WEBHOOK_ENDPOINT_CREATED",
    targetType: "WebhookEndpoint",
    targetId: endpoint.id,
    summary: `Webhook endpoint ${parsed.url} registered`,
  });
  // secret is shown once; the API never returns it again
  return { payload: ok({ id: endpoint.id, url: endpoint.url, secret, eventKinds: parsed.eventKinds }, requestId), status: 201 };
});
