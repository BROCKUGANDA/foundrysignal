import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { requireAuth } from "@/lib/auth/context";
import { listWallets, unlinkWallet } from "@/lib/auth/wallet";

const UnlinkSchema = z.object({ id: z.string().min(1).max(64) });

/** Wallets linked to the signed-in account. Addresses only, never keys. */
export const GET = handler(async ({ requestId }) => {
  const ctx = await requireAuth();
  const wallets = await listWallets(ctx.userId);
  return { payload: ok({ wallets }, requestId) };
});

/** Removes a linked wallet. Sign-in by password/email remains available. */
export const DELETE = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  const body = await req.json().catch(() => ({}));
  const parsed = UnlinkSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiHttpError("VALIDATION_FAILED", "A wallet id is required.", false);
  }
  await unlinkWallet({ userId: ctx.userId, walletId: parsed.data.id });
  return { payload: ok({ unlinked: true }, requestId) };
});
