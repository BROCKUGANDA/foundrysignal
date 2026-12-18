import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { submitPracticeTransfer } from "@/lib/solana/practice";

const SubmitSchema = z.object({
  id: z.string().min(1).max(64),
  signedTransaction: z.string().min(64).max(20_000),
});

/** Submits wallet-signed devnet/testnet bytes and reports the confirmed outcome. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const body = await req.json().catch(() => ({}));
  const parsed = SubmitSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "id and signedTransaction (base64) are required.", false);
  }
  const result = await submitPracticeTransfer({
    userId: ctx.userId,
    id: parsed.data.id,
    signedTransaction: parsed.data.signedTransaction,
  });
  return { payload: ok(result, requestId) };
});
