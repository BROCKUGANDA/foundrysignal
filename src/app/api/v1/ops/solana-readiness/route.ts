import { handler, ok } from "@/lib/contracts/http";
import { requireAuth, requirePlatformRole } from "@/lib/auth/context";
import { collectMainnetReadiness, type MainnetReadinessReport } from "@/lib/solana/mainnet";

// The report performs live RPC reads; a short cache keeps repeated admin
// refreshes from hammering the provider. `?fresh=1` bypasses it.
const CACHE_MS = 30_000;
let cached: { at: number; report: MainnetReadinessReport } | null = null;

/**
 * Read-only mainnet readiness report. Never deploys, signs or transfers.
 * Administrators only: it exposes provider health and treasury addresses.
 */
export const GET = handler(async ({ req, requestId }) => {
  const ctx = await requireAuth();
  await requirePlatformRole(ctx, ["PLATFORM_ADMIN", "MODERATOR"]);

  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) {
    return { payload: ok({ ...cached.report, cached: true }, requestId) };
  }

  const report = await collectMainnetReadiness();
  cached = { at: Date.now(), report };
  return { payload: ok({ ...report, cached: false }, requestId) };
});
