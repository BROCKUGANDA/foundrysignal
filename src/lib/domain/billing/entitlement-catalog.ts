// Canonical entitlement catalog shared by the /entitlements module and tests.
// Pure/client-safe: imports only the EntitlementKey type, never the database.
// Every key here must exist in every PLAN_SEED plan; tests enforce exact parity.

import type { EntitlementKey } from "./plans";

export type EntitlementKind = "boolean" | "limit" | "tier";

export interface EntitlementDefinition {
  key: EntitlementKey;
  label: string;
  description: string;
  kind: EntitlementKind;
}

export const ENTITLEMENT_CATALOG: readonly EntitlementDefinition[] = [
  { key: "dossierAccess", label: "Dossier access", description: "Public dossiers or full access including workspace-private dossiers.", kind: "tier" },
  { key: "ventureRegistrations", label: "Venture registrations", description: "Ventures this workspace can register.", kind: "limit" },
  { key: "researchRunsPerMonth", label: "AI research runs / month", description: "Evidence-grounded research runs in a rolling 30-day window.", kind: "limit" },
  { key: "watchlists", label: "Watchlists", description: "Tracked venture watchlists in this workspace.", kind: "limit" },
  { key: "alerts", label: "Watchlist alerts", description: "Alert rules and alert event delivery.", kind: "boolean" },
  { key: "reportExport", label: "Report export", description: "Download validated research reports.", kind: "boolean" },
  { key: "comparativeResearch", label: "Comparative report diffing", description: "Compare report versions and citation changes.", kind: "boolean" },
  { key: "savedSearches", label: "Saved searches", description: "Saved Discover searches in this workspace.", kind: "limit" },
  { key: "priorityCollection", label: "Priority collection queue", description: "Priority ordering for workspace-triggered collection jobs.", kind: "boolean" },
  { key: "researchRooms", label: "Research rooms", description: "Private team research rooms and shared collections.", kind: "boolean" },
  { key: "rolePermissions", label: "Team roles and permissions", description: "Invite members and assign workspace roles.", kind: "boolean" },
  { key: "auditExports", label: "Workspace audit export", description: "Export the workspace-scoped audit trail as CSV or JSON.", kind: "boolean" },
  { key: "apiAccess", label: "API access", description: "Create workspace API keys and call the developer API.", kind: "boolean" },
  { key: "apiMonthlyCalls", label: "API calls / month", description: "Aggregate API calls across workspace keys in a rolling 30-day window.", kind: "limit" },
  { key: "seats", label: "Seats", description: "Members plus pending workspace invitations.", kind: "limit" },
  { key: "ssoScim", label: "SSO and SCIM", description: "Enterprise single sign-on and SCIM user provisioning.", kind: "boolean" },
];

function numericValue(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }
  return value === true ? -1 : 0;
}

function booleanValue(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toUpperCase();
    return !(v === "" || v === "FALSE" || v === "0" || v === "NO" || v === "OFF" || v === "NONE" || v === "ROADMAP" || v === "NAN" || v === "INFINITY" || v === "-INFINITY");
  }
  return false;
}

/** Human-readable cell value for the plan-by-entitlement matrix. */
export function formatEntitlementValue(key: string, value: unknown): string {
  if (key === "dossierAccess") return value === "FULL" ? "Full" : "Public";
  if (key === "apiAccess" || key === "alerts" || key === "reportExport" || key === "comparativeResearch" || key === "priorityCollection" || key === "researchRooms" || key === "rolePermissions" || key === "auditExports" || key === "ssoScim") {
    return booleanValue(value) ? "Included" : "—";
  }
  const n = numericValue(value);
  if (n === -1) return "Unlimited";
  if (n <= 0) return "—";
  return n.toLocaleString("en-US");
}
