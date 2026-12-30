// Outbound webhooks: workspace-scoped endpoints, signed delivery, retries.
//
// Delivery contract (documented for integrators):
//   POST <endpoint url>
//   X-FoundrySignal-Event: <event kind>
//   X-FoundrySignal-Delivery: <delivery id>   (stable across retries)
//   X-FoundrySignal-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, `${t}.${body}`)>
// Receivers MUST verify the signature over "<t>.<raw body>" and reject a
// timestamp older than 5 minutes (replay guard). Retries are exponential with
// jitter; a delivery is DEAD after MAX_ATTEMPTS, and an endpoint with too many
// consecutive failures is disabled rather than retried forever.

import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { db } from "@/lib/db";
import { guardedFetch } from "@/lib/providers/framework";
import { safeJsonParse } from "@/lib/contracts/guards";

export const WEBHOOK_EVENT_KINDS = [
  "venture.created",
  "venture.updated",
  "token.associated",
  "repository.release",
  "report.published",
  "alert.triggered",
] as const;
export type WebhookEventKind = (typeof WEBHOOK_EVENT_KINDS)[number];

/** Parses the stored eventKinds JSON; malformed or non-array values mean all events. */
export function parseEventKinds(raw: string | null | undefined): string[] {
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((value): value is string => typeof value === "string");
}

const MAX_ATTEMPTS = 8;
const DISABLE_AFTER_FAILURES = 50;
const DELIVERY_TIMEOUT_MS = 10_000;

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("hex")}`;
}

/** Signature header value for a body at time t. */
export function signWebhook(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const v1 = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

/** Constant-time verification (used by tests and by receiver SDKs). */
export function verifyWebhookSignature(secret: string, body: string, header: string, toleranceSec = 300): boolean {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"), "utf8");
  const given = Buffer.from(parts.v1 ?? "", "utf8");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * Queues a delivery for every subscribed, active endpoint of a workspace.
 * Idempotent per (endpoint, eventId): a duplicate event enqueues nothing.
 */
export async function emitWebhookEvent(
  workspaceId: string,
  kind: WebhookEventKind,
  data: Record<string, unknown>,
  eventId: string = `evt_${randomBytes(12).toString("hex")}`
): Promise<number> {
  const endpoints = await db.webhookEndpoint.findMany({ where: { workspaceId, active: true } });
  const body = JSON.stringify({ id: eventId, kind, createdAt: new Date().toISOString(), data });
  let queued = 0;
  for (const endpoint of endpoints) {
    const kinds = parseEventKinds(endpoint.eventKinds);
    if (kinds.length > 0 && !kinds.includes(kind)) continue;
    try {
      await db.webhookDelivery.create({
        data: { endpointId: endpoint.id, eventId: `${eventId}:${endpoint.id}`, eventKind: kind, payloadJson: body },
      });
      queued += 1;
    } catch (err) {
      // P2002 = unique eventId: already queued for this endpoint. Anything else is real.
      if (!(err && typeof err === "object" && "code" in err && err.code === "P2002")) throw err;
    }
  }
  return queued;
}

/** Queues a single synthetic delivery for one endpoint (never broadcasts). */
export async function queueWebhookTest(endpointId: string, workspaceId: string): Promise<string | null> {
  const endpoint = await db.webhookEndpoint.findUnique({ where: { id: endpointId } });
  if (!endpoint || endpoint.workspaceId !== workspaceId) return null;
  const eventId = `evt_test_${randomBytes(12).toString("hex")}`;
  const body = JSON.stringify({
    id: eventId,
    kind: "venture.updated",
    createdAt: new Date().toISOString(),
    data: { test: true, message: "Test delivery from FoundrySignal" },
  });
  try {
    const delivery = await db.webhookDelivery.create({
      data: {
        endpointId: endpoint.id,
        eventId: `${eventId}:${endpoint.id}`,
        eventKind: "venture.updated",
        payloadJson: body,
      },
    });
    return delivery.id;
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "P2002") return null;
    throw err;
  }
}

export type WebhookAttemptOutcome = "DELIVERED" | "FAILED" | "SKIPPED";

/** One delivery attempt. Claims the delivery atomically, then posts the signed
 * payload with the SSRF-safe pinned fetch. Only the HTTP status matters; the
 * response body is discarded and may be JSON/empty (204). */
export async function attemptDelivery(
  deliveryId: string,
  fetchImpl: typeof guardedFetch = guardedFetch
): Promise<WebhookAttemptOutcome> {
  const delivery = await db.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { endpoint: true } });
  if (!delivery || delivery.status === "DELIVERED" || delivery.status === "DEAD") return "FAILED";
  const endpoint = delivery.endpoint;
  if (!endpoint.active) {
    await db.webhookDelivery.updateMany({
      where: { id: delivery.id, status: { in: ["PENDING", "FAILED"] } },
      data: { status: "DEAD", lastError: "Endpoint disabled.", nextAttemptAt: new Date() },
    });
    return "FAILED";
  }
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + DELIVERY_TIMEOUT_MS + 5000);
  const claim = await db.webhookDelivery.updateMany({
    where: { id: delivery.id, status: { in: ["PENDING", "FAILED"] }, nextAttemptAt: { lte: now } },
    data: { nextAttemptAt: leaseUntil },
  });
  if (claim.count !== 1) return "SKIPPED";

  const attempts = delivery.attempts + 1;
  let responseStatus: number | null = null;
  let error: string | null = null;
  try {
    const res = await fetchImpl(endpoint.url, {
      timeoutMs: DELIVERY_TIMEOUT_MS,
      maxBytes: 1024,
      discardBody: true,
      requireTextContentType: false,
      method: "POST",
      body: delivery.payloadJson,
      headers: {
        "content-type": "application/json",
        "user-agent": "FoundrySignal-Webhooks/1.0",
        "x-foundrysignal-event": delivery.eventKind,
        "x-foundrysignal-delivery": delivery.id,
        "x-foundrysignal-signature": signWebhook(endpoint.secret, delivery.payloadJson),
      },
    });
    responseStatus = res.status;
    if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  if (!error) {
    const done = await db.webhookDelivery.updateMany({
      where: { id: delivery.id, nextAttemptAt: leaseUntil, status: { in: ["PENDING", "FAILED"] } },
      data: { status: "DELIVERED", attempts, responseStatus, deliveredAt: new Date(), lastError: null, nextAttemptAt: leaseUntil },
    });
    if (done.count !== 1) return "SKIPPED";
    await db.webhookEndpoint.update({
      where: { id: endpoint.id },
      data: { lastSuccessAt: new Date(), failureCount: 0 },
    });
    return "DELIVERED";
  }

  const dead = attempts >= MAX_ATTEMPTS;
  const backoffMs = Math.min(60 * 60 * 1000, 2 ** attempts * 1000) * (0.5 + Math.random());
  const failed = await db.webhookDelivery.updateMany({
    where: { id: delivery.id, nextAttemptAt: leaseUntil },
    data: {
      status: dead ? "DEAD" : "FAILED",
      attempts,
      responseStatus,
      lastError: error,
      nextAttemptAt: new Date(Date.now() + backoffMs),
    },
  });
  if (failed.count !== 1) return "SKIPPED";
  const { failureCount } = await db.webhookEndpoint.update({
    where: { id: endpoint.id },
    data: { lastFailureAt: new Date(), failureCount: { increment: 1 } },
  });
  if (failureCount >= DISABLE_AFTER_FAILURES) {
    await db.webhookEndpoint.update({ where: { id: endpoint.id }, data: { active: false, disabledAt: new Date() } });
  }
  return "FAILED";
}

/** Worker pass: attempts every due delivery. Returns counts. */
export async function processDueWebhookDeliveries(limit = 20): Promise<{ delivered: number; failed: number; skipped: number }> {
  const due = await db.webhookDelivery.findMany({
    where: { status: { in: ["PENDING", "FAILED"] }, nextAttemptAt: { lte: new Date() } },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
    select: { id: true },
  });
  let delivered = 0;
  let failed = 0;
  let skipped = 0;
  for (const d of due) {
    const outcome = await attemptDelivery(d.id);
    if (outcome === "DELIVERED") delivered += 1;
    else if (outcome === "SKIPPED") skipped += 1;
    else failed += 1;
  }
  return { delivered, failed, skipped };
}
