import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { collectOpsStatus, evaluateOps, type OpsSnapshot } from "@/lib/ops/status";

const CACHE_MS = 15_000;
let cached: { at: number; snapshot: OpsSnapshot } | null = null;

/**
 * Operational status for admins: queue, payments, trading reconciliation,
 * backups, RPC, deployed programs. Read-only and cached briefly so repeated
 * dashboard refreshes do not hammer the provider.
 */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["PLATFORM_ADMIN", "MODERATOR"]);

  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  const usedCache = !fresh && !!cached && Date.now() - (cached?.at ?? 0) < CACHE_MS;
  const snapshot = usedCache ? cached!.snapshot : await collectOpsStatus();

  if (!usedCache) cached = { at: Date.now(), snapshot };
  return { payload: ok({ ...evaluateOps(snapshot), snapshot, cached: usedCache }, requestId) };
});
