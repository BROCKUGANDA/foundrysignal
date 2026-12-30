import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/domain/shared/audit";
import { getEntitlements, hasPaidIntegrationAccess } from "@/lib/domain/billing/entitlements";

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
