"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import type { CurrentPlan, Entitlements } from "@/lib/domain/billing/entitlements";
import type { UsageSummary } from "@/lib/domain/billing/usage";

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
