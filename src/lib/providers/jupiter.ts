// Jupiter adapter — real market data via Jupiter Price API V3.
// The Swap V2 order endpoint (GET /swap/v2/order) powers the trading *preview*
// surface and the order intents; execution (/swap/v2/execute) is implemented
// behind a release gate held OFF. Verified live 2026-12-07: /order returns
// requestId, transaction, lastValidBlockHeight-less fields (requestId is what
// /execute requires back), priceImpact (percent) and feeBps.

import { createBaseProvider, ProviderError } from "./framework";

const JUP_BASE = process.env.JUPITER_API_BASE?.trim() || "https://api.jup.ag";
const PRICE_ROOT = `${JUP_BASE}/price/v3`;
const SWAP_V2_ROOT = `${JUP_BASE}/swap/v2`;

/** Production keys get their own rate budget; keyless calls share 0.5 RPS. */
function apiKeyHeaders(): Record<string, string> {
  const key = process.env.JUPITER_API_KEY?.trim();
  return key ? { "x-api-key": key } : {};
}

export interface TokenPriceResult {
  id: string;
  usdPrice: number | null;
  liquidityUsd: number | null;
  priceChange24h: number | null;
  decimals: number | null;
  blockId: string | null;
  asOf: Date;
}

export interface QuoteResult {
  /** Jupiter order request id — REQUIRED by /execute to find the cached order. */
  quoteId: string | null;
  inMint: string;
  outMint: string;
  inAmount: string;
  outAmount: string;
  slippageBps: number;
  /** Percent (e.g. 0.05 = 0.05%). Derived from the documented `priceImpact`
   * field (deprecated `priceImpactPct` is a decimal ratio). */
  priceImpactPct: number | null;
  /** Provider-reported expiry hint in seconds, when present (RFQ orders). */
  expireAt: string | null;
  /** Platform fee in basis points reported by the order. */
  feeBps: number | null;
  /** Number of legs in the routed plan (0 when the provider omits routePlan). */
  routeLegs: number;
  raw: unknown;
}

export class JupiterAdapter {
  private provider = createBaseProvider({ name: "jupiter", timeoutMs: 12_000 });

  async getHealth() {
    return this.provider.getHealth();
  }

  async getRateLimitState() {
    return this.provider.getRateLimitState();
  }

  /** Price API V3: `GET /price/v3?ids=<mint>[,<mint>]` */
  async getPrices(mints: string[]): Promise<Record<string, TokenPriceResult>> {
    if (mints.length === 0) return {};
    if (mints.length > 50) throw new ProviderError("PERMANENT", "Max 50 mints per request", false);
    const res = await this.provider.fetch(
      { url: `${PRICE_ROOT}?ids=${mints.map(encodeURIComponent).join(",")}`, init: { headers: apiKeyHeaders() } },
      (raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("expected object");
        return raw as Record<string, Record<string, unknown>>;
      }
    );
    const out: Record<string, TokenPriceResult> = {};
    for (const mint of mints) {
      const entry = res.data[mint];
      if (!entry) {
        out[mint] = { id: mint, usdPrice: null, liquidityUsd: null, priceChange24h: null, decimals: null, blockId: null, asOf: res.collectedAt };
        continue;
      }
      out[mint] = {
        id: mint,
        usdPrice: typeof entry.usdPrice === "number" ? entry.usdPrice : null,
        liquidityUsd: typeof entry.liquidity === "number" ? entry.liquidity : null,
        priceChange24h: typeof entry.priceChange24h === "number" ? entry.priceChange24h : null,
        decimals: typeof entry.decimals === "number" ? entry.decimals : null,
        blockId: typeof entry.blockId === "number" ? String(entry.blockId) : null,
        asOf: res.collectedAt,
      };
    }
    return out;
  }

  /** Swap V2 order as a QUOTE: `GET /swap/v2/order?...` without a taker. */
  async getQuote(params: {
    inputMint: string;
    outputMint: string;
    amount: string; // raw integer (adjusted for decimals)
    slippageBps: number;
  }): Promise<QuoteResult> {
    if (!Number.isInteger(Number(params.amount)) || Number(params.amount) <= 0) {
      throw new ProviderError("PERMANENT", "Amount must be a positive integer in raw units", false);
    }
    const qs = new URLSearchParams({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amount: params.amount,
      slippageBps: String(params.slippageBps),
    });
    const res = await this.provider.fetch(
      { url: `${SWAP_V2_ROOT}/order?${qs.toString()}`, init: { headers: apiKeyHeaders() } },
      (raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("expected order object");
        const o = raw as Record<string, unknown>;
        if (typeof o.outAmount !== "string") throw new Error("order response missing outAmount");
        return o;
      }
    );
    const q = res.data;
    // `priceImpact` is already percent; the deprecated `priceImpactPct` is a
    // decimal ratio (0.0005 = 0.05%) and is only used as a fallback.
    const priceImpactPct =
      q.priceImpact !== undefined && q.priceImpact !== null
        ? Number(q.priceImpact)
        : q.priceImpactPct !== undefined && q.priceImpactPct !== null
          ? Number(q.priceImpactPct) * 100
          : null;
    return {
      quoteId: typeof q.requestId === "string" ? q.requestId : null,
      inMint: String(q.inputMint ?? params.inputMint),
      outMint: String(q.outputMint ?? params.outputMint),
      inAmount: String(q.inAmount ?? params.amount),
      outAmount: String(q.outAmount ?? ""),
      slippageBps: Number(q.slippageBps ?? params.slippageBps),
      priceImpactPct,
      expireAt: typeof q.expireAt === "string" ? q.expireAt : null,
      feeBps: typeof q.feeBps === "number" ? q.feeBps : null,
      routeLegs: Array.isArray(q.routePlan) ? (q.routePlan as unknown[]).length : 0,
      raw: q,
    };
  }

  /**
   * Swap API V2 — step 1: create an order bound to the user's wallet. GET with
   * query params; the wallet is the `taker`. Returns an unsigned transaction
   * that MUST be signed client-side by the user's own wallet. The platform
   * never holds signing material. Only reachable after the release gate lifts.
   */
  async createSwapOrder(params: {
    inputMint: string;
    outputMint: string;
    amount: string; // raw integer (adjusted for decimals)
    slippageBps: number;
    user: string; // user's wallet pubkey (base58) — sent as `taker`
  }): Promise<{ orderId: string | null; inAmount: string; outAmount: string; transactionBase64: string; raw: unknown }> {
    const qs = new URLSearchParams({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amount: params.amount,
      slippageBps: String(params.slippageBps),
      taker: params.user,
    });
    const res = await this.provider.fetch(
      {
        url: `${SWAP_V2_ROOT}/order?${qs.toString()}`,
        init: { headers: apiKeyHeaders() },
        timeoutMs: 15_000,
      },
      (raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("expected order object");
        const o = raw as Record<string, unknown>;
        if (typeof o.transaction !== "string" || o.transaction.length === 0) {
          throw new Error("order response missing unsigned transaction");
        }
        return o;
      }
    );
    const o = res.data;
    return {
      orderId: typeof o.requestId === "string" ? o.requestId : null,
      inAmount: String(o.inAmount ?? params.amount),
      outAmount: String(o.outAmount ?? ""),
      transactionBase64: String(o.transaction),
      raw: o,
    };
  }

  /**
   * Swap API V2 — step 2: execute a wallet-signed transaction. Jupiter
   * submits to the network and returns the signature; status stays UNCERTAIN
   * until confirmed onchain. Only reachable after the release gate lifts.
   */
  async executeSwapOrder(params: {
    signedTransactionBase64: string;
    /** requestId from the /order response; /execute requires it. */
    requestId: string;
  }): Promise<{ signature: string | null; status: string; code: number | null; raw: unknown }> {
    const res = await this.provider.fetch(
      {
        url: `${SWAP_V2_ROOT}/execute`,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json", ...apiKeyHeaders() },
          body: JSON.stringify({ signedTransaction: params.signedTransactionBase64, requestId: params.requestId }),
        },
        timeoutMs: 30_000,
      },
      (raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("expected execute object");
        return raw as Record<string, unknown>;
      }
    );
    const e = res.data;
    const signature = typeof e.signature === "string" ? e.signature : null;
    // Never infer Success from the presence of a signature: the provider
    // reports `status` (Success|Failed) plus a numeric `code` (0 = success).
    // Unknown shape stays "Unknown" so callers resolve onchain.
    const status = typeof e.status === "string" ? e.status : "Unknown";
    const code = typeof e.code === "number" ? e.code : null;
    return { signature, status, code, raw: e };
  }
}
