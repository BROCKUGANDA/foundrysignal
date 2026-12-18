import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { submitEvmAttestation } from "@/lib/evm/registry";

const SubmitSchema = z.object({
  id: z.string().min(1).max(64),
  signedTransaction: z.string().min(2).max(200_000).regex(/^0x[0-9a-fA-F]+$/),
});

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const body = await req.json().catch(() => ({}));
  const parsed = SubmitSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "id and 0x-prefixed signedTransaction are required.", false);
  }
  const result = await submitEvmAttestation({ userId: ctx.userId, ...parsed.data });
  return { payload: ok(result, requestId) };
});
