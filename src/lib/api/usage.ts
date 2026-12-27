// Per-key API usage report for the developer dashboard.
//
// Aggregates the metered ApiUsage rows of a workspace's keys over a bounded
// window. Read-only, tenant-scoped: the workspace is supplied by the
// authenticated context, never by the caller. The quota is resolved live from
// the workspace plan and aggregated across all keys.

import { db } from "@/lib/db";
import { getEntitlements, planLimit } from "@/lib/domain/billing/entitlements";

export interface ApiUsageReport {
  windowDays: number;
  since: string;
  totalCalls: number;
  limit: number;
  remaining: number | null;
  keys: Array<{
    keyId: string;
    name: string;
    prefix: string;
    totalCalls: number;
    byStatusClass: Record<string, number>;
    topEndpoints: Array<{ endpoint: string; calls: number }>;
  }>;
}

function statusClass(status: number): string {
  if (status >= 500) return "5xx";
  if (status >= 400) return "4xx";
  if (status >= 300) return "3xx";
  return "2xx";
}

export async function getApiUsageReport(workspaceId: string, days = 30): Promise<ApiUsageReport> {
  const windowDays = Math.min(Math.max(Math.trunc(days) || 30, 1), 90);
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

  const [keys, entitlements] = await Promise.all([
    db.apiKey.findMany({
      where: { workspaceId },
      select: { id: true, name: true, prefix: true },
      orderBy: { createdAt: "asc" },
    }),
    getEntitlements(workspaceId),
  ]);
  const rows = keys.length
    ? await db.apiUsage.findMany({
        where: { apiKeyId: { in: keys.map((k) => k.id) }, createdAt: { gte: since } },
        select: { apiKeyId: true, endpoint: true, status: true },
      })
    : [];

  const perKey = new Map<string, { byStatusClass: Record<string, number>; endpoints: Map<string, number>; total: number }>();
  for (const key of keys) perKey.set(key.id, { byStatusClass: {}, endpoints: new Map(), total: 0 });
  for (const row of rows) {
    const bucket = perKey.get(row.apiKeyId);
    if (!bucket) continue;
    bucket.total += 1;
    const cls = statusClass(row.status);
    bucket.byStatusClass[cls] = (bucket.byStatusClass[cls] ?? 0) + 1;
    bucket.endpoints.set(row.endpoint, (bucket.endpoints.get(row.endpoint) ?? 0) + 1);
  }

  const limit = planLimit(entitlements, "apiMonthlyCalls");
  return {
    windowDays,
    since: since.toISOString(),
    totalCalls: rows.length,
    limit,
    remaining: limit === -1 ? null : Math.max(limit - rows.length, 0),
    keys: keys.map((key) => {
      const bucket = perKey.get(key.id)!;
      return {
        keyId: key.id,
        name: key.name,
        prefix: key.prefix,
        totalCalls: bucket.total,
        byStatusClass: bucket.byStatusClass,
        topEndpoints: [...bucket.endpoints.entries()]
          .map(([endpoint, calls]) => ({ endpoint, calls }))
          .sort((a, b) => b.calls - a.calls)
          .slice(0, 10),
      };
    }),
  };
}
