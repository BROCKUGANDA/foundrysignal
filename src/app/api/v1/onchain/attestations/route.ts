import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import {
  ATTESTATION_KINDS,
  attestationConfig,
  listAttestations,
  normalizeDigest,
  prepareAttestation,
} from "@/lib/solana/attestation";

const DigestSchema = z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/);
const PrepareSchema = z.object({
  wallet: z.string().min(32).max(44),
  digest: DigestSchema,
  kind: z.number().int().min(0).max(ATTESTATION_KINDS.length - 1),
  uriHash: DigestSchema.optional(),
});

/** Attestation history plus whether the registry is configured. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const [attestations, config] = await Promise.all([listAttestations(ctx.userId), Promise.resolve(attestationConfig())]);
  return {
    payload: ok(
      {
        attestations,
        config,
        kinds: ATTESTATION_KINDS,
      },
      requestId,
    ),
  };
});

/**
 * Builds an unsigned `attest` transaction for the configured cluster. The
 * caller's wallet signs; the server never holds a key and never attests on
 * someone's behalf.
 */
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
  const prepared = await prepareAttestation({
    userId: ctx.userId,
    wallet: parsed.data.wallet,
    digest: normalizeDigest(parsed.data.digest),
    kind: parsed.data.kind,
    uriHash: parsed.data.uriHash,
  });
  return { payload: ok(prepared, requestId) };
});
