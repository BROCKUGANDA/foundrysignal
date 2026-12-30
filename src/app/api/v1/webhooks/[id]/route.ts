import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { getEntitlements, hasPaidIntegrationAccess } from "@/lib/domain/billing/entitlements";
import { WEBHOOK_EVENT_KINDS, parseEventKinds } from "@/lib/domain/webhooks/service";
import { assertPublicHttpUrl, ProviderError } from "@/lib/providers/framework";
import { z } from "zod";

const PatchSchema = z
  .object({
    active: z.boolean().optional(),
    url: z.string().url().max(500).optional(),
    description: z.string().max(200).nullable().optional(),
    eventKinds: z.array(z.enum(WEBHOOK_EVENT_KINDS)).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Provide active, url, description, or eventKinds.");

/** Updates/re-enables a webhook endpoint owned by the caller's workspace. */
export const PATCH = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const entitlements = await getEntitlements(ctx.workspaceId);
  if (!hasPaidIntegrationAccess(entitlements)) {
    throw new ApiHttpError("PAYMENT_REQUIRED", "Outbound webhooks require a plan with API/integration access.", false);
  }
  const id = req.nextUrl.pathname.split("/")[4];
  const endpoint = id ? await db.webhookEndpoint.findUnique({ where: { id } }) : null;
  if (!endpoint || endpoint.workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("NOT_FOUND", "Webhook endpoint not found.", false);
  }
  const parsed = PatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", parsed.error.issues[0]?.message ?? "Invalid webhook update.", false);
  }
  const data: {
    active?: boolean;
    url?: string;
    description?: string | null;
    eventKinds?: string;
    disabledAt?: Date | null;
    failureCount?: number;
  } = {};
  if (parsed.data.active !== undefined) {
    data.active = parsed.data.active;
    data.disabledAt = parsed.data.active ? null : new Date();
    if (parsed.data.active) data.failureCount = 0;
  }
  if (parsed.data.description !== undefined) data.description = parsed.data.description;
  if (parsed.data.eventKinds !== undefined) data.eventKinds = JSON.stringify(parsed.data.eventKinds);
  if (parsed.data.url !== undefined) {
    try {
      data.url = (await assertPublicHttpUrl(parsed.data.url)).toString();
    } catch (err) {
      if (err instanceof ProviderError) {
        throw new ApiHttpError("VALIDATION_FAILED", "Webhook URL must be a public http(s) endpoint without credentials.", false);
      }
      throw err;
    }
  }
  const updated = await db.webhookEndpoint.update({ where: { id: endpoint.id }, data });
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "WEBHOOK_ENDPOINT_UPDATED",
    targetType: "WebhookEndpoint",
    targetId: endpoint.id,
    summary: `Webhook endpoint ${updated.url} ${updated.active ? "enabled" : "disabled"}`,
  });
  return {
    payload: ok(
      {
        id: updated.id,
        url: updated.url,
        description: updated.description,
        eventKinds: parseEventKinds(updated.eventKinds),
        active: updated.active,
        failureCount: updated.failureCount,
      },
      requestId,
    ),
  };
});

/**
 * One webhook endpoint: DELETE disables it (?purge=true removes the row and its
 * delivery history). Tenant guard: the endpoint must belong to the caller's
 * workspace even when its id is guessed. Admin-only.
 */
export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const entitlements = await getEntitlements(ctx.workspaceId);
  if (!hasPaidIntegrationAccess(entitlements)) {
    throw new ApiHttpError("PAYMENT_REQUIRED", "Outbound webhooks require a plan with API/integration access.", false);
  }
  const id = req.nextUrl.pathname.split("/")[4]; // /api/v1/webhooks/{id}
  const endpoint = id ? await db.webhookEndpoint.findUnique({ where: { id } }) : null;
  if (!endpoint || endpoint.workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("NOT_FOUND", "Webhook endpoint not found.", false);
  }
  if (req.nextUrl.searchParams.get("purge") === "true") {
    await db.webhookEndpoint.delete({ where: { id: endpoint.id } });
  } else {
    await db.webhookEndpoint.update({ where: { id: endpoint.id }, data: { active: false, disabledAt: new Date() } });
  }
  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "WEBHOOK_ENDPOINT_DELETED",
    targetType: "WebhookEndpoint",
    targetId: endpoint.id,
    summary: `Webhook endpoint ${endpoint.url} removed`,
  });
  return { payload: ok({ id: endpoint.id, removed: true }, requestId) };
});
