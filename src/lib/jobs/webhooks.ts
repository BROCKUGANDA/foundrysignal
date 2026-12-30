import { registerJob, enqueue } from "@/lib/jobs/queue";
import { processDueWebhookDeliveries } from "@/lib/domain/webhooks/service";

// Outbound webhook delivery loop. Self-rescheduling with a time-bucketed
// idempotency key (same pattern as the billing watcher): overlapping boots
// cannot create duplicate loops and a missed tick is recovered on boot.
const WEBHOOK_INTERVAL_MS = 30_000;

async function scheduleNextWebhookPass(): Promise<void> {
  const nextBucket = Math.floor((Date.now() + WEBHOOK_INTERVAL_MS) / WEBHOOK_INTERVAL_MS);
  const runAt = nextBucket * WEBHOOK_INTERVAL_MS;
  await enqueue({
    kind: "webhook_deliver",
    idempotencyKey: `webhook-deliver-${nextBucket}`,
    payload: { scheduledFor: new Date(runAt).toISOString() },
    delayMs: Math.max(0, runAt - Date.now()),
    maxAttempts: 3,
    timeoutMs: 300_000,
  });
}

registerJob("webhook_deliver", async (ctx) => {
  // Schedule the next bucket before doing work so a throw/timeout cannot stop
  // the delivery chain permanently.
  await scheduleNextWebhookPass();
  const counts = await processDueWebhookDeliveries();
  ctx.log("webhook delivery pass", counts);
});

/** Boot-time kick-off (idempotent per bucket). */
export async function ensureWebhookDeliveryScheduled(): Promise<void> {
  await scheduleNextWebhookPass();
}
