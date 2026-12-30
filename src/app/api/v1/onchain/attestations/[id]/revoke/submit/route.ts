import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { submitAttestationRevocation } from "@/lib/solana/attestation";

const SubmitSchema = z.object({
  signedTransaction: z.string().min(64).max(20_000),
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[4];
  if (!id) throw new ApiHttpError("NOT_FOUND", "Attestation not found.", false);
  const parsed = SubmitSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "signedTransaction (base64) is required.", false);
  }
  const result = await submitAttestationRevocation({
    userId: ctx.userId,
    id,
    signedTransaction: parsed.data.signedTransaction,
  });
  return { payload: ok(result, requestId) };
});
