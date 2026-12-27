import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { getAdminBillingSummary } from "@/lib/domain/billing/paystack";

/** Platform-admin billing summary: MRR, active/past-due subscriptions, payments. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["PLATFORM_ADMIN"]);
  const summary = await getAdminBillingSummary();
  return { payload: ok(summary, requestId) };
});
