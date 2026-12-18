/**
 * RPC latency sample (read-only).
 *
 *   bun run bench:rpc [samples]
 *
 * Measures getSlot round-trip on the configured primary and fallback. This is
 * a sample, not an APM: log the output and trend it if you do not have provider
 * p95 metrics. It reports percentiles rather than an average.
 */
import { createSolanaRpc } from "@solana/kit";
import { networkProfile } from "../src/lib/solana/networks";

const samples = Math.min(Math.max(Number(process.argv[2] ?? 20), 5), 200);
const profile = networkProfile("mainnet-beta");
const endpoints = [
  ["primary", profile.rpcUrl],
  ["fallback", profile.fallbackUrl],
] as const;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

for (const [label, url] of endpoints) {
  if (!url) {
    console.log(`${label}: not configured`);
    continue;
  }
  const rpc = createSolanaRpc(url);
  const latencies: number[] = [];
  let errors = 0;
  for (let i = 0; i < samples; i += 1) {
    const started = performance.now();
    try {
      await rpc.getSlot({ commitment: "confirmed" }).send();
      latencies.push(performance.now() - started);
    } catch {
      errors += 1;
    }
  }
  latencies.sort((a, b) => a - b);
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return "invalid-url";
    }
  })();
  console.log(
    `${label} ${host}: n=${samples} errors=${errors} ` +
      `p50=${percentile(latencies, 50).toFixed(0)}ms ` +
      `p95=${percentile(latencies, 95).toFixed(0)}ms ` +
      `p99=${percentile(latencies, 99).toFixed(0)}ms`,
  );
}
