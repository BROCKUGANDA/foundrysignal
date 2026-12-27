import { handler, ok } from "@/lib/contracts/http";
import { listActivePlans } from "@/lib/domain/billing/plans";
import { getPaystackStatus } from "@/lib/domain/billing/paystack";

export const dynamic = "force-dynamic";

/**
 * Public plan catalog — prices and entitlements come from the database
 * (configuration data), never hardcoded. Checkout availability is reported
 * honestly from Paystack configuration.
 */
export const GET = handler(async ({ requestId }) => {
  const [plans, status] = await Promise.all([listActivePlans(), getPaystackStatus()]);
  const purchasingAvailable = status.checkoutReady && status.webhookReady;
  return {
    payload: ok(
      {
        plans,
        purchasingAvailable,
        checkoutProvider: "paystack",
        note: purchasingAvailable
          ? "Paystack hosted checkout is configured; paid subscriptions renew monthly and are managed through Paystack."
          : "Plans are published for transparency; Paystack checkout is not fully configured on this deployment yet. Contact us for Team and Enterprise in the meantime.",
      },
      requestId
    ),
  };
});
