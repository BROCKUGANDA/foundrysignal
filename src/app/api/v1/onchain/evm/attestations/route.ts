import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { ATTESTATION_KINDS } from "@/lib/solana/attestation";
import { evmRegistryConfig, prepareEvmAttestation } from "@/lib/evm/registry";

const DigestSchema = z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/);
const PrepareSchema = z.object({
  wallet: z.string().min(42).max(42),
  digest: DigestSchema,
  kind: z.number().int().min(0).max(ATTESTATION_KINDS.length - 1),
  uriHash: DigestSchema.optional(),
});

export const GET = handler(async ({ requestId }) => {
  await requireAuth();
  return {
    payload: ok({ config: evmRegistryConfig(), kinds: ATTESTATION_KINDS }, requestId),
  };
});

/** Builds an unsigned EVM `attest` call; the user's EVM wallet signs it. */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const body = await req.json().catch(() => ({}));
  const parsed = PrepareSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiHttpError(
      "VALIDATION_FAILED",
      "wallet, digest (32-byte hex), kind (0-3) and optional uriHash are required.",
      false,
    );
  }
  const prepared = await prepareEvmAttestation({ userId: ctx.userId, ...parsed.data });
  return { payload: ok(prepared, requestId) };
});
