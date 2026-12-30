import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requireWorkspaceRole } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { getEntitlements, hasPaidIntegrationAccess } from "@/lib/domain/billing/entitlements";
import { queueWebhookTest } from "@/lib/domain/webhooks/service";

/** Queues one synthetic test delivery for a workspace webhook endpoint. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  requireWorkspaceRole(ctx, "ADMIN");
  const entitlements = await getEntitlements(ctx.workspaceId);
  if (!hasPaidIntegrationAccess(entitlements)) {
    throw new ApiHttpError("PAYMENT_REQUIRED", "Outbound webhooks require a plan with API/integration access.", false);
  }
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[3];
  if (!id) throw new ApiHttpError("VALIDATION_FAILED", "Webhook id required.", false);
  const endpoint = await db.webhookEndpoint.findUnique({ where: { id } });
  if (!endpoint || endpoint.workspaceId !== ctx.workspaceId) {
    throw new ApiHttpError("NOT_FOUND", "Webhook endpoint not found.", false);
  }
  if (!endpoint.active) {
    throw new ApiHttpError("CONFLICT", "Enable this webhook endpoint before sending a test delivery.", false);
  }
  const deliveryId = await queueWebhookTest(endpoint.id, ctx.workspaceId);
  if (!deliveryId) throw new ApiHttpError("INTERNAL", "Could not queue the test delivery.", true);
  return { payload: ok({ queued: true, deliveryId }, requestId), status: 202 };
});
