/**
 * Rewrites legacy OnchainObservation.dataSources entries that stored a full
 * Solana RPC endpoint URL (which may contain a provider API key) to the
 * host-only label. Safe to re-run; only changed rows are written.
 *
 *   bun scripts/sanitize-onchain-datasources.ts
 */

import { db } from "@/lib/db";
import { safeJsonParse } from "@/lib/contracts/guards";
import { rpcHostLabel } from "@/lib/providers/solana";

async function main() {
  const rows = await db.onchainObservation.findMany({
    where: { dataSources: { contains: "solana-rpc:" } },
    select: { id: true, dataSources: true },
  });
  let updated = 0;
  for (const row of rows) {
    const parsed = safeJsonParse<unknown>(row.dataSources, []);
    if (!Array.isArray(parsed)) continue;
    let changed = false;
    const next = parsed.map((entry) => {
      if (typeof entry !== "string" || !entry.startsWith("solana-rpc:")) return entry;
      const raw = entry.slice("solana-rpc:".length);
      const label = `solana-rpc:${rpcHostLabel(raw)}`;
      if (label !== entry) changed = true;
      return label;
    });
    if (!changed) continue;
    await db.onchainObservation.update({
      where: { id: row.id },
      data: { dataSources: JSON.stringify(next) },
    });
    updated += 1;
  }
  console.log(JSON.stringify({ scanned: rows.length, updated }));
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
