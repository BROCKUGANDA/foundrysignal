"use client";

import { useQuery } from "@tanstack/react-query";
import { api, type AccountState } from "@/lib/client/api";

/** Shared account query; uses the same key as the app shell so it dedupes. */
export function useAccount() {
  return useQuery({
    queryKey: ["account"],
    queryFn: () => api.get<AccountState>("/api/v1/account"),
    staleTime: 60_000,
  });
}
