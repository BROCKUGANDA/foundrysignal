// Workspace usage summary for the plan/entitlements surface.
// Counts are live and tenant-scoped; `remaining` is null for unlimited (-1).

import { db } from "@/lib/db";
import { planLimit, type Entitlements } from "./entitlements";

export interface UsageMetric {
  key: string;
  used: number;
  limit: number;
  remaining: number | null;
}

export type UsageSummary = Partial<Record<
  "ventureRegistrations" | "researchRunsPerMonth" | "watchlists" | "savedSearches" | "seats" | "apiMonthlyCalls",
  UsageMetric
>>;

function metric(key: string, used: number, limit: number): UsageMetric {
  return { key, used, limit, remaining: limit === -1 ? null : Math.max(limit - used, 0) };
}

export async function getUsageSummary(workspaceId: string, entitlements: Entitlements): Promise<UsageSummary> {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [
    ventures,
    researchRuns,
    watchlists,
    savedSearches,
    members,
    pendingInvitations,
    apiKeys,
  ] = await Promise.all([
    db.venture.count({ where: { workspaceId } }),
    db.researchRun.count({ where: { workspaceId, createdAt: { gte: since } } }),
    db.watchlist.count({ where: { workspaceId } }),
    db.savedSearch.count({ where: { workspaceId } }),
    db.membership.count({ where: { workspaceId } }),
    db.membershipInvitation.count({
      where: { workspaceId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    }),
    db.apiKey.findMany({ where: { workspaceId }, select: { id: true } }),
  ]);

  const apiKeyIds = apiKeys.map((k) => k.id);
  const apiCalls = apiKeyIds.length
    ? await db.apiUsage.count({ where: { apiKeyId: { in: apiKeyIds }, createdAt: { gte: since } } })
    : 0;

  return {
    ventureRegistrations: metric("ventureRegistrations", ventures, planLimit(entitlements, "ventureRegistrations")),
    researchRunsPerMonth: metric("researchRunsPerMonth", researchRuns, planLimit(entitlements, "researchRunsPerMonth")),
    watchlists: metric("watchlists", watchlists, planLimit(entitlements, "watchlists")),
    savedSearches: metric("savedSearches", savedSearches, planLimit(entitlements, "savedSearches")),
    seats: metric("seats", members + pendingInvitations, planLimit(entitlements, "seats")),
    apiMonthlyCalls: metric("apiMonthlyCalls", apiCalls, planLimit(entitlements, "apiMonthlyCalls")),
  };
}
