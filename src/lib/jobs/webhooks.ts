import { registerJob, enqueue } from "@/lib/jobs/queue";
import { processDueWebhookDeliveries } from "@/lib/domain/webhooks/service";

// Outbound webhook delivery loop. Self-rescheduling with a time-bucketed
// idempotency key (same pattern as the billing watcher): overlapping boots
// cannot create duplicate loops and a missed tick is recovered on boot.
const WEBHOOK_INTERVAL_MS = 30_000;

async function scheduleNextWebhookPass(): Promise<void> {
  const bucket = Math.floor(Date.now() / WEBHOOK_INTERVAL_MS);
  await enqueue({
    kind: "webhook_deliver",
    idempotencyKey: `webhook-deliver-${bucket}`,
    payload: { scheduledFor: new Date(Date.now() + WEBHOOK_INTERVAL_MS).toISOString() },
    delayMs: WEBHOOK_INTERVAL_MS,
    maxAttempts: 3,
  });
}

registerJob("webhook_deliver", async (ctx) => {
  const counts = await processDueWebhookDeliveries();
  ctx.log("webhook delivery pass", counts);
  await scheduleNextWebhookPass();
});

/** Boot-time kick-off (idempotent per bucket). */
export async function ensureWebhookDeliveryScheduled(): Promise<void> {
  await scheduleNextWebhookPass();
}
