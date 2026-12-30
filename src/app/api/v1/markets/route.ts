import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { JupiterAdapter } from "@/lib/providers/jupiter";
import { ProviderError } from "@/lib/providers/framework";
import { isValidSolanaAddress } from "@/lib/providers/solana";
import { resolveVentureAccess } from "@/lib/domain/ventures/access";
import { getTradingReadiness } from "@/lib/domain/trading/gates";
import { z } from "zod";

const SOL_MINT = "So11111111111111111111111111111111111111112";

export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  // Real market snapshots from the registry, newest per token; only ventures
  // visible to the caller's workspace are returned.
  const allTokens = await db.tokenAsset.findMany({
    include: {
      venture: { select: { id: true, name: true, slug: true, visibility: true, workspaceId: true } },
      marketSnapshots: { orderBy: { asOf: "desc" }, take: 1 },
    },
  });
  const tokens: typeof allTokens = [];
  for (const token of allTokens) {
    if ((await resolveVentureAccess(ctx, token.venture)) !== "NONE") tokens.push(token);
  }
  const jup = new JupiterAdapter();
  const mints = tokens.map((t) => t.mint);
  const prices = mints.length > 0 ? await jup.getPrices(mints.slice(0, 50)).catch(() => null) : null;
  return {
    payload: ok(
      tokens.map((t) => ({
        mint: t.mint,
        symbol: t.symbol,
        name: t.name,
        venture: { name: t.venture.name, slug: t.venture.slug },
        association: t.association,
        decimals: t.decimals,
        supply: t.supply,
        latestSnapshot: t.marketSnapshots[0]
          ? { priceUsd: t.marketSnapshots[0].priceUsd, liquidityUsd: t.marketSnapshots[0].liquidityUsd, asOf: t.marketSnapshots[0].asOf.toISOString(), provider: t.marketSnapshots[0].provider }
          : null,
        live: prices ? { priceUsd: prices[t.mint]?.usdPrice ?? null, liquidityUsd: prices[t.mint]?.liquidityUsd ?? null, asOf: prices[t.mint]?.asOf.toISOString() ?? null } : null,
      })),
      requestId
    ),
  };
});

/** Quote preview — REAL Jupiter quotes. Execution is gated OFF. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const body = await req.json().catch(() => ({}));
  const parsed = z
    .object({
      inputMint: z.string().min(32).max(64),
      outputMint: z.string().min(32).max(64),
      amount: z.string().regex(/^\d+$/, "Amount must be a raw integer string").max(30),
      slippageBps: z.number().int().min(0).max(3000).default(50),
    })
    .parse(body);
  if (!isValidSolanaAddress(parsed.inputMint) || !isValidSolanaAddress(parsed.outputMint)) {
    throw new ApiHttpError("BAD_REQUEST", "Input and output mints must be valid Solana addresses.", false);
  }
  if (parsed.inputMint === parsed.outputMint) {
    throw new ApiHttpError("BAD_REQUEST", "Input and output mints must differ.", false);
  }

  const jup = new JupiterAdapter();
  let quote;
  try {
    quote = await jup.getQuote({
      inputMint: parsed.inputMint,
      outputMint: parsed.outputMint,
      amount: parsed.amount,
      slippageBps: parsed.slippageBps,
    });
  } catch (err) {
    if (err instanceof ProviderError) {
      throw new ApiHttpError("PROVIDER_UNAVAILABLE", `Quote provider unavailable (${err.kind}).`, err.retryable);
    }
    throw err;
  }

  // Record the quote as a QUOTE_PREVIEW transaction record (never auto-executed)
  const record = await db.transactionRecord.create({
    data: {
      userId: ctx.userId,
      kind: "QUOTE_PREVIEW",
      status: "QUOTED",
      inputMint: quote.inMint,
      outputMint: quote.outMint,
      inAmount: quote.inAmount,
      outAmount: quote.outAmount,
      slippageBps: quote.slippageBps,
      priceImpactPct: quote.priceImpactPct,
      quoteId: quote.quoteId,
      quoteExpiresAt: new Date(Date.now() + 45_000), // quotes are short-lived
    },
  });

  const readiness = await getTradingReadiness();
  return {
    payload: ok(
      {
        recordId: record.id,
        quoteId: quote.quoteId,
        inMint: quote.inMint,
        outMint: quote.outMint,
        inAmount: quote.inAmount,
        outAmount: quote.outAmount,
        slippageBps: quote.slippageBps,
        priceImpactPct: quote.priceImpactPct,
        expiresAt: record.quoteExpiresAt?.toISOString(),
        execution: {
          allowed: readiness.executionAllowed,
          code: readiness.executionAllowed ? "EXECUTION_ENABLED" : "EXECUTION_GATED",
          note: readiness.executionAllowed
            ? "Release gates are clear. Record this quote as an order intent, then prepare a wallet-bound transaction to sign client-side."
            : `Execution is disabled — ${readiness.blockReason}. Quotes are provided for research preview only.`,
        },
      },
      requestId
    ),
    status: 200,
  };
});
