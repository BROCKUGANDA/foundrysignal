import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { getTradingReadiness } from "@/lib/domain/trading/gates";
import { JupiterAdapter } from "@/lib/providers/jupiter";
import { ProviderError } from "@/lib/providers/framework";
import { isValidSolanaAddress } from "@/lib/providers/solana";
import { z } from "zod";

const bodySchema = z.object({
  walletAddress: z.string().min(32).max(64),
});

/**
 * Build a wallet-bound Jupiter Swap V2 order for an existing order intent.
 * Requires the same release-gate conditions as /trading/execute: while gated
 * this endpoint never calls the provider and never returns a transaction.
 */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const readiness = await getTradingReadiness();
  if (!readiness.executionAllowed) {
    throw new ApiHttpError("EXECUTION_GATED", `Trading execution is disabled — ${readiness.blockReason}.`, false);
  }
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[4];
  if (!id) throw new ApiHttpError("NOT_FOUND", "Order intent not found.", false);
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("BAD_REQUEST", "walletAddress is required.", false);
  }
  const walletAddress = parsed.data.walletAddress;
  if (!isValidSolanaAddress(walletAddress)) {
    throw new ApiHttpError("BAD_REQUEST", "walletAddress must be a valid Solana address.", false);
  }

  const intent = await db.transactionRecord.findUnique({ where: { id } });
  if (!intent || intent.userId !== ctx.userId || intent.kind !== "ORDER_INTENT") {
    throw new ApiHttpError("NOT_FOUND", "Order intent not found for this account.", false);
  }
  if (intent.status !== "INTENT_RECORDED") {
    throw new ApiHttpError("CONFLICT", `Order intent is not executable (status ${intent.status}).`, false);
  }
  if (intent.quoteExpiresAt && intent.quoteExpiresAt.getTime() < Date.now()) {
    throw new ApiHttpError("QUOTE_EXPIRED", "Order intent quote has expired — record a fresh order intent.", false);
  }
  if (!intent.inputMint || !intent.outputMint || !intent.inAmount || !intent.outAmount) {
    throw new ApiHttpError("CONFLICT", "Order intent is missing quote fields; record a fresh order intent.", false);
  }

  const jup = new JupiterAdapter();
  let order;
  try {
    order = await jup.createSwapOrder({
      inputMint: intent.inputMint,
      outputMint: intent.outputMint,
      amount: intent.inAmount,
      slippageBps: intent.slippageBps ?? 50,
      user: walletAddress,
    });
  } catch (err) {
    if (err instanceof ProviderError) {
      throw new ApiHttpError(
        "PROVIDER_UNAVAILABLE",
        `Swap order provider unavailable (${err.kind}). No transaction was prepared.`,
        err.retryable,
      );
    }
    throw err;
  }
  if (!order.orderId || !order.transactionBase64) {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The swap provider returned an incomplete order.", true);
  }
  if (order.inAmount !== intent.inAmount) {
    throw new ApiHttpError("QUOTE_CHANGED", "The provider changed the input amount — record a fresh quote.", true);
  }
  let outAmount: bigint;
  let quotedOut: bigint;
  try {
    outAmount = BigInt(order.outAmount);
    quotedOut = BigInt(intent.outAmount);
  } catch {
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The swap provider returned an invalid output amount.", true);
  }
  const slippageBps = BigInt(Math.max(intent.slippageBps ?? 0, 0));
  const minOut = (quotedOut * (10_000n - slippageBps)) / 10_000n;
  if (outAmount < minOut) {
    throw new ApiHttpError(
      "QUOTE_CHANGED",
      "The refreshed swap output fell below the quoted slippage floor — record a fresh quote.",
      true,
    );
  }

  const expiresAt = new Date(Date.now() + 30_000);
  const updated = await db.transactionRecord.updateMany({
    where: { id: intent.id, userId: ctx.userId, kind: "ORDER_INTENT", status: "INTENT_RECORDED" },
    data: {
      quoteId: order.orderId,
      inAmount: order.inAmount,
      outAmount: order.outAmount,
      quoteExpiresAt: expiresAt,
      failureReason: null,
    },
  });
  if (updated.count !== 1) {
    throw new ApiHttpError("CONFLICT", "Order intent changed while preparing the transaction — try again.", true);
  }

  return {
    payload: ok(
      {
        intentId: intent.id,
        walletAddress,
        orderId: order.orderId,
        transaction: order.transactionBase64,
        inAmount: order.inAmount,
        outAmount: order.outAmount,
        slippageBps: intent.slippageBps ?? 50,
        expiresAt: expiresAt.toISOString(),
        note: "Unsigned transaction prepared from a fresh wallet-bound Jupiter order. Sign it in your wallet; nothing has been sent.",
      },
      requestId,
    ),
  };
});
