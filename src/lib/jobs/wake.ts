// Cross-process wake channel for the job queue.
//
// The durable source of truth stays JobRecord in PostgreSQL: enqueue writes the
// row, and every worker claims jobs atomically with a lease (safe across
// processes). This Redis pub/sub channel only removes poll latency: a worker in
// any process is nudged the moment a job is enqueued instead of waiting for the
// next poll tick. Without REDIS_URL everything still works on the poll loop.
//
// Deliberately not BullMQ: the DB ledger backs the admin console, ops checks and
// dead-letter workflows, and a second source of truth would duplicate them.
// Losing Redis degrades latency, never correctness (at-least-once via leases).

import Redis from "ioredis";

export const WAKE_CHANNEL = "foundrysignal:jobs:wake";

export function redisUrl(): string | null {
  const url = process.env.REDIS_URL?.trim();
  return url ? url : null;
}

let publisher: Redis | null = null;

/** Fire-and-forget nudge to all subscribed workers. Never throws. */
export async function publishWake(): Promise<void> {
  const url = redisUrl();
  if (!url) return;
  try {
    publisher ??= new Redis(url, { maxRetriesPerRequest: 1, lazyConnect: false });
    await publisher.publish(WAKE_CHANNEL, String(Date.now()));
  } catch {
    // Redis down or misconfigured: the poll loop is the fallback.
  }
}

/**
 * Subscribe to wake signals. Returns an unsubscribe function, or null when no
 * REDIS_URL is configured (poll-only mode).
 */
export function subscribeWake(onWake: () => void): (() => void) | null {
  const url = redisUrl();
  if (!url) return null;
  const subscriber = new Redis(url, { maxRetriesPerRequest: null });
  subscriber.on("error", () => {
    // Connection errors are non-fatal: the poll loop keeps the queue draining.
  });
  void subscriber.subscribe(WAKE_CHANNEL).catch(() => undefined);
  subscriber.on("message", () => onWake());
  return () => {
    subscriber.disconnect();
  };
}

/** Test/shutdown helper: drop the shared publisher connection. */
export function closeWakeConnections(): void {
  publisher?.disconnect();
  publisher = null;
}
