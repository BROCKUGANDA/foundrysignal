/**
 * Confirmation polling shared by practice transfers and attestations.
 * Reads only; never signs. Expiration uses the block height the transaction
 * was built against, when the caller has it.
 */

import { createSolanaRpc } from "@solana/kit";

/**
 * UNCERTAIN = we could not establish the outcome within the polling budget.
 * It is not a failure: the transaction may still land, so callers keep the
 * signature for a later re-confirmation instead of treating it as terminal.
 */
export type ConfirmationStatus = "CONFIRMED" | "FAILED" | "EXPIRED" | "UNCERTAIN";

export interface ConfirmationOutcome {
  status: ConfirmationStatus;
  error: string | null;
}

/** Broadcasts already-signed wire bytes; never signs. */
export async function sendRawSolanaTransaction(rpcUrl: string, signedTransaction: string): Promise<string> {
  const rpc = createSolanaRpc(rpcUrl);
  return rpc
    .sendTransaction(signedTransaction as Parameters<typeof rpc.sendTransaction>[0], {
      encoding: "base64",
      preflightCommitment: "confirmed",
      maxRetries: 0n,
    })
    .send();
}

/** True when a send failure does not prove the transaction was rejected before broadcast. */
export function isAmbiguousSolanaSendError(message: string): boolean {
  if (/timeout|timed out|network|fetch|ECONN|socket|429|5\d\d|already processed|already been processed|duplicate/i.test(message)) {
    return true;
  }
  return !/simulation failed|insufficient|invalid|blockhash not found|permanent|unauthorized|signature verification/i.test(message);
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

export async function confirmSignature(
  rpcUrl: string,
  signature: string,
  lastValidBlockHeight?: bigint,
  attempts = 20,
): Promise<ConfirmationOutcome> {
  const rpc = createSolanaRpc(rpcUrl);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const statuses = await rpc
      .getSignatureStatuses([
        signature as Parameters<typeof rpc.getSignatureStatuses>[0][0],
      ], { searchTransactionHistory: true })
      .send();
    const value = statuses.value?.[0];
    if (value) {
      if (value.err) return { status: "FAILED", error: JSON.stringify(value.err) };
      if (value.confirmationStatus === "confirmed" || value.confirmationStatus === "finalized") {
        return { status: "CONFIRMED", error: null };
      }
    }
    if (lastValidBlockHeight !== undefined) {
      try {
        const height = await rpc.getBlockHeight({ commitment: "confirmed" }).send();
        if (BigInt(height) > lastValidBlockHeight) {
          return { status: "EXPIRED", error: "The blockhash expired before the transaction confirmed." };
        }
      } catch {
        // Height read failed; keep polling until the attempt budget is spent.
      }
    }
    await sleep(750);
  }
  return { status: "UNCERTAIN", error: `Confirmation not observed after ${(attempts * 0.75).toFixed(1)} seconds; the transaction may still land.` };
}
