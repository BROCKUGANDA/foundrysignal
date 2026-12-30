import { describe, expect, test } from "bun:test";
import { ProviderError } from "@/lib/providers/framework";
import {
  classifyExecuteError,
  resolveSwapOutcome,
  type SwapSolanaReader,
} from "@/lib/domain/trading/outcome";
import type { TokenBalanceEntry } from "@/lib/domain/trading/binding";

const wallet = "WALLET";
const intent = {
  inputMint: "IN",
  outputMint: "OUT",
  inAmount: "100",
  outAmount: "50",
  slippageBps: 100,
};
const pre: TokenBalanceEntry[] = [
  { mint: "IN", owner: wallet, amount: "100" },
  { mint: "OUT", owner: wallet, amount: "0" },
];
const goodPost: TokenBalanceEntry[] = [
  { mint: "IN", owner: wallet, amount: "0" },
  { mint: "OUT", owner: wallet, amount: "50" },
];
const badPost: TokenBalanceEntry[] = [
  { mint: "IN", owner: wallet, amount: "0" },
  { mint: "OUT", owner: wallet, amount: "40" },
];

function reader(overrides: Partial<SwapSolanaReader> = {}): SwapSolanaReader {
  return {
    getSignatureStatus: async () => ({ confirmed: true, err: null }),
    getTransactionTokenBalances: async () => ({ pre, post: goodPost, err: null }),
    ...overrides,
  };
}

describe("swap outcome resolution", () => {
  test("chain confirmation and matching balances confirm even when provider status is not Success", async () => {
    const out = await resolveSwapOutcome({
      execution: { signature: "sig", status: "Failed", code: 1 },
      intent,
      wallet,
      solana: reader(),
    });
    expect(out.status).toBe("CONFIRMED");
    expect(out.failureReason).toBeNull();
  });

  test("confirmed swap below slippage floor fails", async () => {
    const out = await resolveSwapOutcome({
      execution: { signature: "sig", status: "Success", code: 0 },
      intent,
      wallet,
      solana: reader({ getTransactionTokenBalances: async () => ({ pre, post: badPost, err: null }) }),
    });
    expect(out.status).toBe("FAILED");
    expect(out.failureReason).toContain("Intent mismatch");
  });

  test("unindexed balances stay uncertain and are never charged", async () => {
    const out = await resolveSwapOutcome({
      execution: { signature: "sig", status: "Success", code: 0 },
      intent,
      wallet,
      solana: reader({ getTransactionTokenBalances: async () => null }),
    });
    expect(out.status).toBe("UNCERTAIN");
  });

  test("unconfirmed transaction stays uncertain", async () => {
    const out = await resolveSwapOutcome({
      execution: { signature: "sig", status: "Success", code: 0 },
      intent,
      wallet,
      solana: reader({ getSignatureStatus: async () => ({ confirmed: false, err: null }) }),
    });
    expect(out.status).toBe("UNCERTAIN");
  });

  test("onchain error fails and missing signature fails", async () => {
    const failed = await resolveSwapOutcome({
      execution: { signature: "sig", status: "Success", code: 0 },
      intent,
      wallet,
      solana: reader({ getSignatureStatus: async () => ({ confirmed: false, err: { InstructionError: [] } }) }),
    });
    expect(failed.status).toBe("FAILED");
    const missing = await resolveSwapOutcome({
      execution: { signature: null, status: "Failed", code: 400 },
      intent,
      wallet,
      solana: reader(),
    });
    expect(missing.status).toBe("FAILED");
  });

  test("execute error classification only fails definitive provider rejections", () => {
    expect(classifyExecuteError(new ProviderError("PERMANENT", "bad tx", false)).status).toBe("FAILED");
    expect(classifyExecuteError(new ProviderError("TIMEOUT", "slow", true)).status).toBe("UNCERTAIN");
    expect(classifyExecuteError(new ProviderError("NETWORK", "reset", true)).status).toBe("UNCERTAIN");
    expect(classifyExecuteError(new Error("unknown")).status).toBe("UNCERTAIN");
  });
});
