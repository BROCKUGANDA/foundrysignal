import { NextResponse } from "next/server";
import { handler, ok } from "@/lib/contracts/http";
import { processPaystackWebhook } from "@/lib/domain/billing/paystack";
import { clientIp } from "@/lib/auth/client-ip";
import { rateLimit } from "@/lib/rate-limit";

// Per-IP throttle for the unauthenticated webhook endpoint — Postgres-backed,
// so the limit holds across processes and restarts. Paystack retries arrive
// from a small, stable set of source addresses.
const WEBHOOK_WINDOW_MS = 10 * 60 * 1000;
const WEBHOOK_MAX_PER_WINDOW = 300;

// Paystack webhook — signature-verified over the RAW body (Paystack-Signature
// HMAC-SHA512 over "<t>.<raw>", or legacy x-paystack-signature HMAC-SHA512),
// idempotent by event id (BillingWebhookEvent ledger). This is the only route
// that mutates subscriptions from provider events; redirect callbacks verify
// separately through /billing/verify.
export const POST = handler(async ({ req, requestId }) => {
  const throttle = await rateLimit({
    key: `webhook:${clientIp(req)}`,
    limit: WEBHOOK_MAX_PER_WINDOW,
    windowMs: WEBHOOK_WINDOW_MS,
  });
  if (!throttle.allowed) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "Too many requests. Try again later.", retryable: true, requestId } },
      { status: 429 }
    );
  }
  const raw = await req.text();
  const outcome = await processPaystackWebhook(raw, {
    paystackSignature: req.headers.get("paystack-signature"),
    legacySignature: req.headers.get("x-paystack-signature"),
  });

  return NextResponse.json(
    ok({ received: true, eventId: outcome.eventId, outcome: outcome.outcome }, requestId),
    { status: 200 }
  );
});
