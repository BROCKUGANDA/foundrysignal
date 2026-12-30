import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { prepareAttestationRevocation } from "@/lib/solana/attestation";

const PrepareSchema = z.object({ wallet: z.string().min(32).max(44) });

export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const id = req.nextUrl.pathname.split("/").filter(Boolean)[4];
  if (!id) throw new ApiHttpError("NOT_FOUND", "Attestation not found.", false);
  const parsed = PrepareSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "wallet (base58 address) is required.", false);
  }
  const prepared = await prepareAttestationRevocation({
    userId: ctx.userId,
    id,
    wallet: parsed.data.wallet,
  });
  return { payload: ok(prepared, requestId) };
});
