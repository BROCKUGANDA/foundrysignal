"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import type { CurrentPlan, Entitlements } from "@/lib/domain/billing/entitlements";
import type { UsageMetric, UsageSummary } from "@/lib/domain/billing/usage";

export type { UsageMetric };

export const USAGE_LABELS: Record<string, string> = {
  ventureRegistrations: "Venture registrations",
  researchRunsPerMonth: "AI research runs (30d)",
  watchlists: "Watchlists",
  savedSearches: "Saved searches",
  seats: "Seats",
  apiMonthlyCalls: "API calls (30d)",
};

export function usageText(metric: UsageMetric): string {
  if (metric.limit === -1) return `${metric.used} / Unlimited`;
  return `${metric.used} / ${metric.limit}`;
}

export interface EntitlementsResponse {
  plan: CurrentPlan;
  entitlements: Entitlements;
  usage: UsageSummary;
}

export function useEntitlements() {
  return useQuery({
    queryKey: ["entitlements"],
    queryFn: () => api.get<EntitlementsResponse>("/api/v1/entitlements"),
    staleTime: 30_000,
  });
}

export function hasEntitlement(entitlements: Entitlements | undefined, key: string): boolean {
  if (!entitlements) return false;
  const value = entitlements[key];
  if (value === true) return true;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toUpperCase();
    return !(v === "" || v === "FALSE" || v === "0" || v === "NO" || v === "OFF" || v === "NONE" || v === "ROADMAP");
  }
  return false;
}

export function hasPaidIntegrationAccess(entitlements: Entitlements | undefined): boolean {
  if (!entitlements) return false;
  const apiAccess = entitlements.apiAccess;
  const apiMonthlyCalls = entitlements.apiMonthlyCalls;
  const accessGranted = apiAccess === true || (typeof apiAccess === "number" && apiAccess > 0);
  const calls = typeof apiMonthlyCalls === "number" ? apiMonthlyCalls : Number(apiMonthlyCalls ?? 0);
  return accessGranted && Number.isFinite(calls) && calls > 0;
}
