// Transaction helpers shared by quota, last-owner and settlement paths.

import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

function readCode(value: unknown): unknown {
  if (value && typeof value === "object" && "code" in value) return value.code;
  return undefined;
}

function isRetryableConflict(error: unknown): boolean {
  if (readCode(error) === "P2034") return true;
  if (error && typeof error === "object" && "meta" in error) {
    const meta = error.meta;
    if (meta && typeof meta === "object" && "code" in meta) {
      return meta.code === "40001" || meta.code === "40P01";
    }
  }
  return false;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** Runs a serializable transaction and retries PostgreSQL serialization conflicts. */
export async function withSerializableRetry<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  attempts = 4
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await db.$transaction(fn, { isolationLevel: "Serializable" });
    } catch (error) {
      lastError = error;
      if (!isRetryableConflict(error) || attempt === attempts - 1) throw error;
      await delay(10 * 2 ** attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Serializable transaction retry budget exhausted.");
}
