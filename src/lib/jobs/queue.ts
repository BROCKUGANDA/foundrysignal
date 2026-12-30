// Durable DB-backed job queue (BullMQ-compatible contract).
// Production driver swap: implement enqueue/claim on Redis+BullMQ; handlers unchanged.

import { db } from "@/lib/db";
import { randomUUID } from "crypto";
import { getEntitlements, isEntitled } from "@/lib/domain/billing/entitlements";
import { publishWake, subscribeWake } from "./wake";

export type JobFailureClass = "TRANSIENT" | "PERMANENT";

export interface EnqueueOptions {
  kind: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  queue?: string;
  maxAttempts?: number;
  timeoutMs?: number;
  delayMs?: number;
  /** Higher runs first; paid priority-collection plans use 10. */
  priority?: number;
}

/** Returns the queue priority for collection work triggered by a workspace. */
export async function collectionPriorityForWorkspace(workspaceId: string): Promise<number> {
  try {
    const entitlements = await getEntitlements(workspaceId);
    return isEntitled(entitlements, "priorityCollection") ? 10 : 0;
  } catch {
    return 0;
  }
}

export interface JobHandlerContext {
  jobId: string;
  attempt: number;
  payload: Record<string, unknown>;
  log: (message: string, data?: Record<string, unknown>) => void;
}

export type JobHandler = (ctx: JobHandlerContext) => Promise<void>;

const registry = new Map<string, JobHandler>();

export function registerJob(kind: string, handler: JobHandler): void {
  registry.set(kind, handler);
}

function backoffDelayMs(attempt: number): number {
  // exponential with jitter: base 1s → 32s, ±30% jitter
  const base = Math.min(1000 * Math.pow(2, attempt - 1), 32_000);
  const jitter = base * (0.7 + Math.random() * 0.6);
  return Math.round(jitter);
}

function isUniqueConstraintError(err: unknown): boolean {
  return !!err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002";
}

export async function enqueue(opts: EnqueueOptions): Promise<string> {
  const data = {
    kind: opts.kind,
    idempotencyKey: opts.idempotencyKey,
    payloadJson: JSON.stringify(opts.payload),
    queue: opts.queue ?? "default",
    maxAttempts: opts.maxAttempts ?? 5,
    timeoutMs: opts.timeoutMs ?? 60_000,
    priority: opts.priority ?? 0,
    runAt: new Date(Date.now() + (opts.delayMs ?? 0)),
  };
  try {
    const job = await db.jobRecord.create({ data });
    void publishWake();
    return job.id;
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    const existing = await db.jobRecord.findUnique({ where: { idempotencyKey: opts.idempotencyKey } });
    if (!existing) throw err;
    if (existing.status === "DEAD" || existing.status === "COMPLETED") {
      const reset = await db.jobRecord.updateMany({
        where: { id: existing.id, status: existing.status },
        data: {
          status: "QUEUED",
          payloadJson: data.payloadJson,
          queue: data.queue,
          maxAttempts: data.maxAttempts,
          timeoutMs: data.timeoutMs,
          priority: data.priority,
          runAt: data.runAt,
          attempts: 0,
          leasedUntil: null,
          startedAt: null,
          finishedAt: null,
          failureClass: null,
          lastError: null,
          logsJson: null,
        },
      });
      if (reset.count === 1) {
        void publishWake();
        return existing.id;
      }
      const latest = await db.jobRecord.findUnique({ where: { idempotencyKey: opts.idempotencyKey } });
      return latest?.id ?? existing.id;
    }
    return existing.id;
  }
}

function classifyFailure(err: unknown): JobFailureClass {
  const msg = String(err);
  if (/rate limited|timeout|timed out|ECONN|fetch failed|circuit breaker/i.test(msg)) return "TRANSIENT";
  if (/authentication|auth failure|malformed|invalid|private|blocked|not exist|404/i.test(msg)) return "PERMANENT";
  return "TRANSIENT";
}

/** Claims due jobs with lease semantics; called by the worker loop. */
async function claimDueJobs(limit: number) {
  const due = await db.jobRecord.findMany({
    where: {
      status: { in: ["QUEUED", "FAILED"] },
      runAt: { lte: new Date() },
      attempts: { lt: 10 },
      OR: [{ leasedUntil: null }, { leasedUntil: { lte: new Date() } }],
    },
    orderBy: [{ priority: "desc" }, { runAt: "asc" }],
    take: limit,
  });
  const claimed: string[] = [];
  for (const job of due) {
    const res = await db.jobRecord.updateMany({
      where: { id: job.id, OR: [{ leasedUntil: null }, { leasedUntil: { lte: new Date() } }] },
      data: { status: "RUNNING", leasedUntil: new Date(Date.now() + job.timeoutMs + 5000), startedAt: new Date() },
    });
    if (res.count === 1) claimed.push(job.id);
  }
  return claimed;
}

async function runJob(jobId: string): Promise<void> {
  const job = await db.jobRecord.findUnique({ where: { id: jobId } });
  if (!job) return;
  const handler = registry.get(job.kind);
  const attempt = job.attempts + 1;
  const claimedLease = job.leasedUntil;
  const logs: string[] = [];
  const log = (message: string, data?: Record<string, unknown>) => {
    logs.push(JSON.stringify({ t: Date.now(), message, ...data }));
  };

  if (!handler) {
    await db.jobRecord.updateMany({
      where: { id: job.id, status: "RUNNING", leasedUntil: claimedLease },
      data: { status: "DEAD", failureClass: "PERMANENT", lastError: `No handler registered for kind ${job.kind}`, attempts: attempt, finishedAt: new Date(), leasedUntil: null },
    });
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Job timeout after ${job.timeoutMs}ms`)), job.timeoutMs);
      if (timer && typeof timer === "object" && "unref" in timer) timer.unref();
    });
    await Promise.race([
      handler({
        jobId: job.id,
        attempt,
        payload: JSON.parse(job.payloadJson) as Record<string, unknown>,
        log,
      }),
      timeout,
    ]);
    await db.jobRecord.updateMany({
      where: { id: job.id, status: "RUNNING", leasedUntil: claimedLease },
      data: { status: "COMPLETED", attempts: attempt, finishedAt: new Date(), logsJson: logs.join("\n"), lastError: null, failureClass: null, leasedUntil: null },
    });
  } catch (err) {
    const failureClass = classifyFailure(err);
    const message = String(err).slice(0, 500);
    const willRetry = failureClass === "TRANSIENT" && attempt < job.maxAttempts;
    await db.jobRecord.updateMany({
      where: { id: job.id, status: "RUNNING", leasedUntil: claimedLease },
      data: {
        status: willRetry ? "FAILED" : "DEAD",
        attempts: attempt,
        lastError: message,
        failureClass,
        logsJson: logs.join("\n"),
        runAt: willRetry ? new Date(Date.now() + backoffDelayMs(attempt)) : undefined,
        finishedAt: willRetry ? undefined : new Date(),
        leasedUntil: null,
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

let workerRunning = false;
let workerInterval: ReturnType<typeof setInterval> | null = null;
let wakeUnsubscribe: (() => void) | null = null;

async function workerTick(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const ids = await claimDueJobs(3);
    for (const id of ids) {
      await runJob(id);
    }
    await requeueExpiredLeases();
  } catch (err) {
    console.error(JSON.stringify({ level: "error", component: "worker", message: String(err) }));
  } finally {
    workerRunning = false;
  }
}

/**
 * Starts the in-process worker loop. The 2s poll is the durable fallback; a
 * Redis wake signal (REDIS_URL) makes jobs run immediately across processes.
 * Safe to run in several processes at once: claims are atomic leases.
 */
export function startWorker(opts?: { unref?: boolean }): void {
  if (workerInterval) return;
  workerInterval = setInterval(() => {
    void workerTick();
  }, 2000);
  wakeUnsubscribe = subscribeWake(() => {
    void workerTick();
  });
  // Default unref so a dev server can exit cleanly; a standalone worker keeps
  // the process alive because the interval must be ref'd.
  if (opts?.unref !== false && typeof workerInterval === "object" && "unref" in workerInterval) {
    (workerInterval as unknown as { unref: () => void }).unref();
  }
}

/** Stops the loop and its wake subscription (tests, graceful shutdown). */
export function stopWorker(): void {
  if (workerInterval) clearInterval(workerInterval);
  workerInterval = null;
  wakeUnsubscribe?.();
  wakeUnsubscribe = null;
}

async function requeueExpiredLeases(): Promise<void> {
  const now = new Date();
  const expired = await db.jobRecord.findMany({
    where: { status: "RUNNING", leasedUntil: { lte: now } },
    take: 10,
  });
  for (const job of expired) {
    const nextAttempt = job.attempts + 1;
    const willRetry = nextAttempt < job.maxAttempts;
    await db.jobRecord.updateMany({
      where: { id: job.id, status: "RUNNING", leasedUntil: { lte: now } },
      data: {
        status: willRetry ? "FAILED" : "DEAD",
        attempts: { increment: 1 },
        lastError: (job.lastError ?? "") + " | lease expired",
        runAt: willRetry ? new Date(Date.now() + backoffDelayMs(nextAttempt)) : undefined,
        finishedAt: willRetry ? undefined : new Date(),
        leasedUntil: null,
        failureClass: job.failureClass ?? "TRANSIENT",
      },
    });
  }
}

export function newIdempotencyKey(prefix: string): string {
  return `${prefix}:${randomUUID()}`;
}
