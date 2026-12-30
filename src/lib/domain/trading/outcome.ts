// Outcome resolution for gated swap execution: onchain confirmation plus
// balance-delta binding against the order intent, independent of the provider
// status string. Provider errors after submission are classified as uncertain
// unless the provider definitively rejected the request.

import { ProviderError } from "@/lib/providers/framework";
import { verifySwapBalances, type SwapIntent, type TokenBalanceEntry } from "./binding";

export interface SwapSolanaReader {
  getSignatureStatus(signature: string): Promise<{ confirmed: boolean; err: unknown }>;
  getTransactionTokenBalances(
    signature: string,
  ): Promise<{ pre: TokenBalanceEntry[]; post: TokenBalanceEntry[]; err: unknown } | null>;
}

export interface SwapExecutionResult {
  signature: string | null;
  status: string;
  code: number | null;
}

export interface ResolvedSwapOutcome {
  status: "CONFIRMED" | "FAILED" | "UNCERTAIN";
  failureReason: string | null;
}

export interface ClassifiedExecuteError {
  status: "FAILED" | "UNCERTAIN";
  failureReason: string;
  retryable: boolean;
}

export function classifyExecuteError(err: unknown): ClassifiedExecuteError {
  if (err instanceof ProviderError) {
    if (err.kind === "PERMANENT") {
      return {
        status: "FAILED",
        failureReason: `Provider execution failed (${err.kind}): ${err.message}`,
        retryable: err.retryable,
      };
    }
    return {
      status: "UNCERTAIN",
      failureReason: `Provider execution outcome unknown (${err.kind}): ${err.message}`,
      retryable: true,
    };
  }
  return {
    status: "UNCERTAIN",
    failureReason: `Execution outcome unknown: ${String(err)}`,
    retryable: true,
  };
}

export async function resolveSwapOutcome(input: {
  execution: SwapExecutionResult;
  intent: SwapIntent;
  wallet: string;
  solana: SwapSolanaReader;
}): Promise<ResolvedSwapOutcome> {
  const { execution, intent, wallet, solana } = input;
  if (!execution.signature) {
    return {
      status: "FAILED",
      failureReason: `Provider status ${execution.status}${execution.code !== null ? ` (code ${execution.code})` : ""} with no signature`,
    };
  }

  let confirmed = false;
  try {
    const confirm = await solana.getSignatureStatus(execution.signature);
    if (confirm.err) {
      return { status: "FAILED", failureReason: `Onchain execution failed: ${JSON.stringify(confirm.err)}` };
    }
    confirmed = confirm.confirmed;
  } catch {
    return { status: "UNCERTAIN", failureReason: "Onchain confirmation probe failed." };
  }
  if (!confirmed) {
    return {
      status: "UNCERTAIN",
      failureReason: `Onchain confirmation not observed (provider status ${execution.status}).`,
    };
  }

  // A landed transaction is only CONFIRMED when its balance deltas match the
  // intent; provider status strings never bypass this check.
  try {
    const balances = await solana.getTransactionTokenBalances(execution.signature);
    if (!balances) {
      return {
        status: "UNCERTAIN",
        failureReason: "The swap landed but its balances are not indexed yet; not charged.",
      };
    }
    if (balances.err) {
      return { status: "FAILED", failureReason: `Onchain execution failed: ${JSON.stringify(balances.err)}` };
    }
    const binding = verifySwapBalances({ intent, wallet, pre: balances.pre, post: balances.post });
    if (!binding.ok) {
      return { status: "FAILED", failureReason: `Intent mismatch: ${binding.reason}` };
    }
  } catch {
    return { status: "UNCERTAIN", failureReason: "Onchain balance probe failed." };
  }

  return { status: "CONFIRMED", failureReason: null };
}
