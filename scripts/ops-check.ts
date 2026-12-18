/**
 * Operational status check (read-only).
 *
 *   bun run ops:check
 *
 * Prints the same checks as GET /api/v1/ops/status and exits 1 on a FAIL.
 * Warnings do not fail the command; they are listed for the runbook.
 */
import { collectOpsStatus, evaluateOps } from "../src/lib/ops/status";

const snapshot = await collectOpsStatus();
const report = evaluateOps(snapshot);

console.log(`Ops status — ${snapshot.generatedAt}`);
console.log(`environment: ${snapshot.environment} · uptime: ${Math.round(snapshot.uptimeSeconds)}s`);
console.log(`queue: ${JSON.stringify(snapshot.queue)} · db: ${snapshot.dbLatencyMs ?? "unreachable"}ms`);
console.log("");

for (const check of report.checks) {
  console.log(`[${check.status}] ${check.id} — ${check.detail}`);
  if (check.status !== "PASS" && check.remediation) console.log(`       → ${check.remediation}`);
}

console.log("");
console.log(`ready: ${report.ready ? "yes" : "no"} · blockers: ${report.blockers.length} · warnings: ${report.warnings.length}`);
if (!report.ready) {
  console.log(`blocking checks: ${report.blockers.join(", ")}`);
  const webhook = process.env.OPS_ALERT_WEBHOOK_URL?.trim();
  if (webhook) {
    const text = `FoundrySignal ops FAIL (${snapshot.environment}): ${report.blockers.join(", ")}`;
    try {
      await fetch(webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, content: text }),
      });
    } catch {
      console.error("Ops alert webhook could not be reached.");
    }
  }
  process.exit(1);
}
