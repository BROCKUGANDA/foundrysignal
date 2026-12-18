// Pure balance-delta binding for a landed swap against its order intent.
import { describe, expect, test } from "bun:test";
import { verifySwapBalances, type TokenBalanceEntry } from "@/lib/domain/trading/binding";

const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const IN_MINT = "So11111111111111111111111111111111111111112";
const OUT_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const OTHER_MINT = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

const intent = {
  inputMint: IN_MINT,
  outputMint: OUT_MINT,
  inAmount: "1000",
  outAmount: "500",
  slippageBps: 50, // 0.5% → floor 497.5 → 497 (integer division)
};

function entry(mint: string, amount: string, owner = WALLET): TokenBalanceEntry {
  return { mint, owner, amount };
}

describe("swap balance binding", () => {
  test("accepts a swap within the quoted input and slippage floor", () => {
    const result = verifySwapBalances({
      intent,
      wallet: WALLET,
      pre: [entry(IN_MINT, "1000")],
      post: [entry(OUT_MINT, "500")],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.inputDelta).toBe(1000n);
      expect(result.outputDelta).toBe(500n);
      expect(result.minOutput).toBe(497n);
    }
  });

  test("rejects output below the slippage floor", () => {
    const result = verifySwapBalances({
      intent,
      wallet: WALLET,
      pre: [entry(IN_MINT, "1000")],
      post: [entry(OUT_MINT, "496")],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/slippage floor/);
  });

  test("rejects spending more input than quoted", () => {
    const result = verifySwapBalances({
      intent,
      wallet: WALLET,
      pre: [entry(IN_MINT, "2000")],
      post: [entry(OUT_MINT, "500")],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/more than the quoted/);
  });

  test("rejects when the input mint was never spent", () => {
    const result = verifySwapBalances({
      intent,
      wallet: WALLET,
      pre: [entry(IN_MINT, "1000")],
      post: [entry(IN_MINT, "1000"), entry(OUT_MINT, "500")],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/spent none/);
  });

  test("rejects an unexpected extra token leaving the wallet", () => {
    const result = verifySwapBalances({
      intent,
      wallet: WALLET,
      pre: [entry(IN_MINT, "1000"), entry(OTHER_MINT, "10")],
      post: [entry(OUT_MINT, "500"), entry(OTHER_MINT, "0")],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/unexpected token/);
  });

  test("ignores balances owned by another wallet", () => {
    const result = verifySwapBalances({
      intent,
      wallet: WALLET,
      pre: [entry(IN_MINT, "1000", "someone-else")],
      post: [entry(OUT_MINT, "500", "someone-else")],
    });
    expect(result.ok).toBe(false);
  });

  test("fails closed when the intent has no quote fields", () => {
    const result = verifySwapBalances({
      intent: { inputMint: IN_MINT, outputMint: OUT_MINT, inAmount: null, outAmount: null, slippageBps: 50 },
      wallet: WALLET,
      pre: [entry(IN_MINT, "1000")],
      post: [entry(OUT_MINT, "500")],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/missing quote fields/);
  });
});
