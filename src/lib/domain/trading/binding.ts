/**
 * Content binding for a landed swap: compare the wallet's token balance
 * deltas against the order intent that authorized it. A swap only counts as
 * CONFIRMED (and is only charged) when it spent no more than the quoted input
 * and delivered at least the slippage-adjusted output.
 *
 * Pure: the caller supplies the parsed token balances, so this is testable
 * without an RPC.
 */

export interface TokenBalanceEntry {
  mint: string;
  owner: string | null;
  amount: string; // raw integer string
}

export interface SwapIntent {
  inputMint: string | null;
  outputMint: string | null;
  inAmount: string | null;
  outAmount: string | null;
  slippageBps: number | null;
}

export type BindingResult =
  | { ok: true; inputDelta: bigint; outputDelta: bigint; minOutput: bigint }
  | { ok: false; reason: string };

function balanceOf(entries: readonly TokenBalanceEntry[], wallet: string, mint: string): bigint {
  return entries
    .filter((entry) => entry.owner === wallet && entry.mint === mint)
    .reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
}

export function verifySwapBalances(input: {
  intent: SwapIntent;
  wallet: string;
  pre: readonly TokenBalanceEntry[];
  post: readonly TokenBalanceEntry[];
}): BindingResult {
  const { intent, wallet, pre, post } = input;
  if (!intent.inputMint || !intent.outputMint || !intent.inAmount || !intent.outAmount) {
    return { ok: false, reason: "The order intent is missing quote fields, so the swap cannot be verified." };
  }

  const expectedInput = BigInt(intent.inAmount);
  const expectedOutput = BigInt(intent.outAmount);
  const slippageBps = BigInt(Math.max(intent.slippageBps ?? 0, 0));
  const minOutput = (expectedOutput * (10_000n - slippageBps)) / 10_000n;

  const inputDelta =
    balanceOf(pre, wallet, intent.inputMint) - balanceOf(post, wallet, intent.inputMint);
  const outputDelta =
    balanceOf(post, wallet, intent.outputMint) - balanceOf(pre, wallet, intent.outputMint);

  if (inputDelta <= 0n) {
    return { ok: false, reason: "The wallet spent none of the intent's input mint." };
  }
  if (inputDelta > expectedInput) {
    return {
      ok: false,
      reason: `The wallet spent ${inputDelta} of the input mint, more than the quoted ${expectedInput}.`,
    };
  }
  if (outputDelta < minOutput) {
    return {
      ok: false,
      reason: `The wallet received ${outputDelta} of the output mint, below the slippage floor ${minOutput}.`,
    };
  }

  // No other mint may leave the wallet: that would be an unrequested outflow
  // hidden inside the routed swap.
  const mints = new Set([...pre, ...post].map((entry) => entry.mint));
  for (const mint of mints) {
    if (mint === intent.inputMint || mint === intent.outputMint) continue;
    const delta = balanceOf(post, wallet, mint) - balanceOf(pre, wallet, mint);
    if (delta < 0n) {
      return { ok: false, reason: `An unexpected token (${mint}) left the wallet during the swap.` };
    }
  }

  return { ok: true, inputDelta, outputDelta, minOutput };
}
