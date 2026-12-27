import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { db } from "@/lib/db";
import { getTradingReadiness, REVIEW_GATE_KEYS } from "@/lib/domain/trading/gates";
import { recordAudit } from "@/lib/domain/shared/audit";
import { JupiterAdapter } from "@/lib/providers/jupiter";
import { SolanaAdapter, isValidSolanaAddress } from "@/lib/providers/solana";
import { ProviderError } from "@/lib/providers/framework";
import { decodeWireTransaction } from "@/lib/solana/wire";
import { verifySwapBalances } from "@/lib/domain/trading/binding";
import { z } from "zod";

const bodySchema = z.object({
  intentId: z.string().min(1),
  walletAddress: z.string().min(32).max(64),
  signedTransaction: z.string().min(256).max(8192),
});

/**
 * Execution endpoint. Refuses with EXECUTION_GATED unless every release gate
 * is APPROVED, the kill switch is CLEAR and TRADING_ENABLED=true. While gated
 * this route is a hard no-op: no provider calls, nothing signed or submitted.
 *
 * Post-gate pipeline (unreachable until all conditions pass):
 *   1. load the caller's ORDER_INTENT record (session + tenant bound),
 *   2. submit the CLIENT-signed transaction to Jupiter Swap V2 /execute —
 *      signing always happened in the user's own wallet; the platform never
 *      holds signing material,
 *   3. record the signature and resolve onchain status to CONFIRMED/UNCERTAIN,
 *      never silently assume success.
 */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const readiness = await getTradingReadiness();

  if (!readiness.executionAllowed) {
    throw new ApiHttpError("EXECUTION_GATED", `Trading execution is disabled — ${readiness.blockReason}.`, false, {
      readiness,
      pendingGates: REVIEW_GATE_KEYS,
    });
  }

  const body = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiHttpError("BAD_REQUEST", "Execution requires intentId, walletAddress and signedTransaction (base64).", false);
  }
  const { intentId, walletAddress, signedTransaction } = parsed.data;
  if (!isValidSolanaAddress(walletAddress)) {
    throw new ApiHttpError("BAD_REQUEST", "walletAddress must be a valid Solana address.", false);
  }

  // Signer binding (F-3/F-19, partial): the wallet that pays for and signs the
  // submitted bytes must be the wallet named in the request. Mint/amount/
  // slippage binding against the stored intent still requires a balance-delta
  // simulation before execution is enabled.
  const wire = decodeWireTransaction(signedTransaction);
  if (wire.feePayer !== walletAddress) {
    throw new ApiHttpError("BAD_REQUEST", "The signed transaction's fee payer is not walletAddress.", false);
  }

  const intent = await db.transactionRecord.findUnique({ where: { id: intentId } });
  if (!intent || intent.userId !== ctx.userId || intent.kind !== "ORDER_INTENT") {
    throw new ApiHttpError("NOT_FOUND", "Order intent not found for this account.", false);
  }
  // Only a fresh, unconsumed, unexpired intent can execute. Consumed, failed
  // and stale-quote intents are rejected before any provider call (F-4).
  if (intent.status !== "INTENT_RECORDED") {
    throw new ApiHttpError("CONFLICT", `Order intent is not executable (status ${intent.status}).`, false);
  }
  if (intent.quoteExpiresAt && intent.quoteExpiresAt.getTime() < Date.now()) {
    throw new ApiHttpError("QUOTE_EXPIRED", "Order intent quote has expired — record a fresh order intent.", false);
  }
  // Atomic claim (F-4): the conditional updateMany is the concurrency guard.
  // Exactly ONE concurrent caller wins the transition ORDER_INTENT → SWAP;
  // every other caller loses (count 0 → conflict) and can never double-submit.
  const claim = await db.transactionRecord.updateMany({
    where: { id: intent.id, userId: ctx.userId, kind: "ORDER_INTENT", status: "INTENT_RECORDED" },
    data: { kind: "SWAP", status: "SUBMITTED" },
  });
  if (claim.count !== 1) {
    throw new ApiHttpError("CONFLICT", "Order intent was already consumed by another execution attempt.", false);
  }

  if (!intent.quoteId) {
    await db.transactionRecord.update({
      where: { id: intent.id },
      data: { status: "FAILED", failureReason: "Intent has no provider requestId; record a fresh order intent." },
    });
    throw new ApiHttpError("QUOTE_EXPIRED", "Order intent is missing its provider requestId; record a fresh order intent.", false);
  }

  const jup = new JupiterAdapter();
  let execution;
  try {
    execution = await jup.executeSwapOrder({ signedTransactionBase64: signedTransaction, requestId: intent.quoteId });
  } catch (err) {
    if (err instanceof ProviderError) {
      // A timeout or network error after the request left the process is
      // ambiguous: the swap may have landed. Record UNCERTAIN (with the
      // provider requestId for reconciliation), never FAILED.
      const ambiguous = err.kind === "TIMEOUT" || err.kind === "NETWORK";
      await db.transactionRecord.update({
        where: { id: intent.id },
        data: {
          status: ambiguous ? "UNCERTAIN" : "FAILED",
          failureReason: `Provider execution ${ambiguous ? "outcome unknown" : "failed"} (${err.kind}): ${err.message}`,
        },
      });
      throw new ApiHttpError("PROVIDER_UNAVAILABLE", `Execution provider unavailable (${err.kind}). ${ambiguous ? "The outcome is unknown; reconcile by requestId before retrying." : "No funds moved by this call."}`, err.retryable);
    }
    // Unknown failure: release the claim to FAILED so the intent is auditable.
    await db.transactionRecord.update({
      where: { id: intent.id },
      data: { status: "FAILED", failureReason: `Execution aborted before submission: ${String(err)}` },
    }).catch(() => undefined);
    throw err;
  }

  // Resolve onchain status immediately; anything unconfirmed stays UNCERTAIN.
  let status: string = "UNCERTAIN";
  let confirmationError: string | null = null;
  if (execution.signature && execution.status === "Success") {
    try {
      const solana = new SolanaAdapter();
      const confirm = await solana.getSignatureStatus(execution.signature);
      status = confirm.err ? "FAILED" : confirm.confirmed ? "CONFIRMED" : "UNCERTAIN";
      confirmationError = confirm.err ? JSON.stringify(confirm.err) : null;

      // A landed swap is only CONFIRMED (and only charged) when its token
      // balance deltas match the intent: no more input spent than quoted and
      // at least the slippage-adjusted output received.
      if (status === "CONFIRMED") {
        const balances = await solana.getTransactionTokenBalances(execution.signature).catch(() => null);
        if (!balances) {
          status = "UNCERTAIN";
          confirmationError = "The swap landed but its balances are not indexed yet; not charged.";
        } else if (balances.err) {
          status = "FAILED";
          confirmationError = JSON.stringify(balances.err);
        } else {
          const binding = verifySwapBalances({
            intent,
            wallet: walletAddress,
            pre: balances.pre,
            post: balances.post,
          });
          if (!binding.ok) {
            status = "FAILED";
            confirmationError = `Intent mismatch: ${binding.reason}`;
          }
        }
      }
    } catch {
      status = "UNCERTAIN"; // confirmation probe failed — record stays UNCERTAIN, never fabricated
    }
  } else if (execution.signature) {
    // The provider returned a signature but not a clean Success: the chain,
    // not the provider string, decides the outcome.
    try {
      const solana = new SolanaAdapter();
      const confirm = await solana.getSignatureStatus(execution.signature);
      status = confirm.err ? "FAILED" : confirm.confirmed ? "CONFIRMED" : "UNCERTAIN";
      confirmationError = confirm.err ? JSON.stringify(confirm.err) : `Provider status ${execution.status}`;
    } catch {
      status = "UNCERTAIN";
      confirmationError = `Provider status ${execution.status}; onchain probe failed`;
    }
  } else {
    status = "FAILED";
    confirmationError = `Provider status ${execution.status}${execution.code !== null ? ` (code ${execution.code})` : ""} with no signature`;
  }

  const record = await db.transactionRecord.update({
    where: { id: intent.id },
    data: {
      status,
      signature: execution.signature,
      failureReason: status === "FAILED" ? `Execution ${execution.status}${confirmationError ? `: ${confirmationError}` : ""}` : null,
    },
  });

  await recordAudit({
    actorId: ctx.userId,
    workspaceId: ctx.workspaceId,
    action: "TRADING_EXECUTION",
    targetType: "TransactionRecord",
    targetId: record.id,
    summary: `Swap execution ${status}${execution.signature ? ` · sig ${execution.signature.slice(0, 16)}…` : ""}`,
    metadata: { intentId, walletAddress, providerStatus: execution.status, providerCode: execution.code, signature: execution.signature, feeBps: intent.feeBps, chargedOn: status === "CONFIRMED" ? "transaction" : "none" },
  });

  return {
    payload: ok(
      {
        recordId: record.id,
        status: record.status,
        signature: record.signature,
        failureReason: record.failureReason,
        note:
          "Onchain outcomes are recorded honestly: CONFIRMED only after onchain confirmation, UNCERTAIN when the network has not confirmed, FAILED with the provider-reported reason.",
      },
      requestId
    ),
  };
});
