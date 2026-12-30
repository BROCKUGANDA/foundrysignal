import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { adminGrantWorkspacePlan, adminRevokeWorkspacePlan, getAdminBillingSummary } from "@/lib/domain/billing/paystack";
import { z } from "zod";

/** Platform-admin billing summary: MRR, active/past-due subscriptions, payments. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["PLATFORM_ADMIN"]);
  const summary = await getAdminBillingSummary();
  return { payload: ok(summary, requestId) };
});

const AdminBillingActionSchema = z.object({
  action: z.enum(["grant_plan", "revoke_to_explorer"]),
  workspaceId: z.string().min(1),
  planCode: z.string().min(1).optional(),
  months: z.number().int().min(1).max(120).nullable().optional(),
  reason: z.string().trim().min(8).max(500),
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["PLATFORM_ADMIN"]);
  const body = AdminBillingActionSchema.parse(await req.json().catch(() => ({})));
  if (body.action === "grant_plan") {
    if (!body.planCode) {
      throw new ApiHttpError("VALIDATION_FAILED", "planCode is required for grant_plan.", false);
    }
    const result = await adminGrantWorkspacePlan({
      actorId: ctx.userId,
      workspaceId: body.workspaceId,
      planCode: body.planCode,
      months: body.months ?? null,
      reason: body.reason,
    });
    return { payload: ok(result, requestId) };
  }
  const result = await adminRevokeWorkspacePlan({
    actorId: ctx.userId,
    workspaceId: body.workspaceId,
    reason: body.reason,
  });
  return { payload: ok(result, requestId) };
});
