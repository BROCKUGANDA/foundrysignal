import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import {
  PRACTICE_MAX_LAMPORTS,
  listPracticeTransfers,
  preparePracticeTransfer,
} from "@/lib/solana/practice";
import { practiceNetworks } from "@/lib/solana/networks";

const PrepareSchema = z.object({
  network: z.enum(["devnet", "testnet"]),
  wallet: z.string().min(32).max(44),
  destination: z.string().min(32).max(44).optional(),
  lamports: z
    .union([z.string().regex(/^\d{1,15}$/), z.number().int().nonnegative()])
    .transform((value) => BigInt(value)),
});

/** Recent practice transfers for the signed-in account. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const transfers = await listPracticeTransfers(ctx.userId);
  return {
    payload: ok(
      {
        transfers,
        networks: practiceNetworks(),
        maxLamports: PRACTICE_MAX_LAMPORTS.toString(),
      },
      requestId,
    ),
  };
});

/**
 * Builds an unsigned devnet/testnet transfer. The wallet signs it client-side;
 * the server never sees a private key.
 */
export const POST = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const body = await req.json().catch(() => ({}));
  const parsed = PrepareSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiHttpError(
      "VALIDATION_FAILED",
      "network (devnet|testnet), wallet and lamports (string or integer) are required.",
      false,
    );
  }
  const prepared = await preparePracticeTransfer({
    userId: ctx.userId,
    network: parsed.data.network,
    wallet: parsed.data.wallet,
    destination: parsed.data.destination,
    lamports: parsed.data.lamports,
  });
  return { payload: ok(prepared, requestId) };
});
