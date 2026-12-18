// Prometheus text-exposition metrics for the ops surface.
//
// Read-only: counts from the database plus process/host gauges. No
// unbounded-cardinality labels (statuses and fixed buckets only), so a
// long-running scrape cannot explode the time series.

import { db } from "@/lib/db";
import os from "node:os";

function line(name: string, help: string, type: "gauge" | "counter", samples: Array<{ labels?: Record<string, string>; value: number }>): string[] {
  const out = [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`];
  for (const sample of samples) {
    const labels = sample.labels
      ? `{${Object.entries(sample.labels).map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, "_")}"`).join(",")}}`
      : "";
    out.push(`${name}${labels} ${sample.value}`);
  }
  return out;
}

export async function collectMetrics(): Promise<string> {
  const mem = process.memoryUsage();
  const lines: string[] = [
    ...line("foundrysignal_up", "Server is serving metrics.", "gauge", [{ value: 1 }]),
    ...line("foundrysignal_uptime_seconds", "Process uptime.", "gauge", [{ value: Math.round(process.uptime()) }]),
    ...line("foundrysignal_process_memory_bytes", "Process memory by area.", "gauge", [
      { labels: { area: "rss" }, value: mem.rss },
      { labels: { area: "heap_used" }, value: mem.heapUsed },
      { labels: { area: "heap_total" }, value: mem.heapTotal },
    ]),
    ...line("foundrysignal_host_memory_bytes", "Host memory.", "gauge", [
      { labels: { kind: "total" }, value: os.totalmem() },
      { labels: { kind: "free" }, value: os.freemem() },
    ]),
  ];

  const started = Date.now();
  try {
    await db.$queryRaw`SELECT 1`;
    lines.push(...line("foundrysignal_db_up", "Database answered a trivial query.", "gauge", [{ value: 1 }]));
    lines.push(...line("foundrysignal_db_latency_ms", "Trivial query latency.", "gauge", [{ value: Date.now() - started }]));

    const jobs = await db.jobRecord.groupBy({ by: ["status"], _count: { _all: true } });
    lines.push(
      ...line(
        "foundrysignal_jobs",
        "Job records by status.",
        "gauge",
        jobs.map((j) => ({ labels: { status: j.status }, value: j._count._all })),
      ),
    );

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [ventures, evidence, users, runs24h, failed24h, pendingDeliveries] = await Promise.all([
      db.venture.count(),
      db.evidenceSource.count(),
      db.user.count({ where: { status: "ACTIVE" } }),
      db.researchRun.count({ where: { createdAt: { gte: since24h } } }),
      db.researchRun.count({ where: { createdAt: { gte: since24h }, status: "FAILED" } }),
      db.webhookDelivery.count({ where: { status: { in: ["PENDING", "FAILED"] } } }),
    ]);
    lines.push(...line("foundrysignal_ventures_total", "Registered ventures.", "gauge", [{ value: ventures }]));
    lines.push(...line("foundrysignal_evidence_total", "Evidence source records.", "gauge", [{ value: evidence }]));
    lines.push(...line("foundrysignal_users_active", "Active users.", "gauge", [{ value: users }]));
    lines.push(...line("foundrysignal_research_runs_24h", "Research runs started in the last 24h.", "gauge", [{ value: runs24h }]));
    lines.push(...line("foundrysignal_research_runs_failed_24h", "Research runs failed in the last 24h.", "gauge", [{ value: failed24h }]));
    lines.push(...line("foundrysignal_webhook_deliveries_pending", "Webhook deliveries awaiting success.", "gauge", [{ value: pendingDeliveries }]));
  } catch {
    // Never fail the scrape: an unreachable DB is itself the signal.
    lines.push(...line("foundrysignal_db_up", "Database answered a trivial query.", "gauge", [{ value: 0 }]));
  }

  return lines.join("\n") + "\n";
}
