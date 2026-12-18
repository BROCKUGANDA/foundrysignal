// Job wake channel (Redis pub/sub) and worker completion.
//
// The DB queue is the source of truth; Redis only removes poll latency. When
// no Redis is reachable (e.g. CI without a Redis service) the wake tests are
// skipped, while the worker test still proves the durable poll path works.

import { afterAll, describe, expect, test } from "bun:test";
import Redis from "ioredis";

const { db } = await import("@/lib/db");
const { enqueue, registerJob, startWorker, stopWorker } = await import("@/lib/jobs/queue");
const { publishWake, subscribeWake, closeWakeConnections, WAKE_CHANNEL } = await import("@/lib/jobs/wake");

const redisUrl = process.env.REDIS_URL?.trim() ?? "";
let redisUp = false;
if (redisUrl) {
  const probe = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 1500 });
  try {
    await probe.connect();
    await probe.ping();
    redisUp = true;
  } catch {
    redisUp = false;
  } finally {
    probe.disconnect();
  }
}

const createdJobIds: string[] = [];
const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

afterAll(async () => {
  stopWorker();
  closeWakeConnections();
  await db.jobRecord.deleteMany({ where: { id: { in: createdJobIds } } });
  await db.$disconnect();
});

describe("worker (durable poll path)", () => {
  test("a registered handler runs an enqueued job to COMPLETED", async () => {
    const kind = `test_noop_${suffix}`;
    let ran = 0;
    registerJob(kind, async () => {
      ran += 1;
    });
    startWorker();
    const jobId = await enqueue({ kind, idempotencyKey: `${kind}:${Math.random()}`, payload: {} });
    createdJobIds.push(jobId);

    const deadline = Date.now() + 8_000;
    let job = await db.jobRecord.findUnique({ where: { id: jobId } });
    while (job?.status !== "COMPLETED" && Date.now() < deadline) {
      await Bun.sleep(200);
      job = await db.jobRecord.findUnique({ where: { id: jobId } });
    }
    expect(job?.status).toBe("COMPLETED");
    expect(ran).toBe(1);
  }, 15_000);
});

describe.skipIf(!redisUp)("wake channel (Redis)", () => {
  test("a published wake reaches subscribers", async () => {
    const received = new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(false), 3_000);
      const unsubscribe = subscribeWake(() => {
        clearTimeout(timeout);
        unsubscribe?.();
        resolve(true);
      });
    });
    // Let the SUBSCRIBE round trip complete before publishing (workers
    // subscribe at boot, long before any publish).
    await Bun.sleep(200);
    await publishWake();
    expect(await received).toBe(true);
  }, 10_000);

  test("the channel name is stable (deployments rely on it)", () => {
    expect(WAKE_CHANNEL).toBe("foundrysignal:jobs:wake");
  });
});

describe.skipIf(redisUp)("wake channel (no Redis)", () => {
  test("subscribeWake is a no-op without REDIS_URL", () => {
    // A configured Redis would make this assertion wrong; this block only runs
    // when Redis is unreachable, where the honest contract is poll-only mode.
    const saved = process.env.REDIS_URL;
    process.env.REDIS_URL = "";
    try {
      expect(subscribeWake(() => undefined)).toBeNull();
    } finally {
      process.env.REDIS_URL = saved;
    }
  });
});
