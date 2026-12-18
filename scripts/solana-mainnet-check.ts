/**
 * Solana mainnet readiness check (read-only).
 *
 *   bun run check:solana-mainnet
 *
 * Prints the same checklist the admin API returns and exits 1 when any check
 * FAILs, so CI or a release gate can block on it. It never deploys, signs,
 * transfers or writes to the database.
 */
import { collectMainnetReadiness } from "../src/lib/solana/mainnet";

const report = await collectMainnetReadiness();

const symbols: Record<string, string> = { PASS: "PASS", WARN: "WARN", FAIL: "FAIL" };
console.log(`Solana mainnet readiness — ${report.generatedAt}`);
console.log(`scope: ${report.scope}`);
console.log(`cluster: ${report.cluster} · environment: ${report.config.environment}`);
console.log(`primary: ${report.primary?.host ?? "unreachable"} (${report.primary?.latencyMs ?? "?"}ms)`);
console.log(`fallback: ${report.fallback ? `${report.fallback.host} (${report.fallback.latencyMs}ms)` : "not configured"}`);
console.log("");

for (const check of report.checks) {
  console.log(`[${symbols[check.status]}] ${check.id} — ${check.detail}`);
  if (check.status !== "PASS" && check.remediation) console.log(`       → ${check.remediation}`);
}

console.log("");
console.log(`ready: ${report.ready ? "yes" : "no"} · blockers: ${report.blockers.length} · warnings: ${report.warnings.length}`);
if (!report.ready) {
  console.log(`blocking checks: ${report.blockers.join(", ")}`);
  process.exit(1);
}
