// Pricing copy is derived from the live entitlement matrix so the published
// plan page cannot drift from server-side gates. Pure module: no database or
// server-only imports.

import type { PlanView } from "./plans";

function num(entitlements: Record<string, unknown>, key: string): number {
  const value = entitlements[key];
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }
  return value === true ? -1 : 0;
}

function flag(entitlements: Record<string, unknown>, key: string): boolean {
  const value = entitlements[key];
  if (value === true) return true;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    const v = value.trim().toUpperCase();
    return !(v === "" || v === "FALSE" || v === "0" || v === "NO" || v === "OFF" || v === "NONE" || v === "ROADMAP");
  }
  return false;
}

function limitText(n: number, singular: string, plural: string, unlimited: string): string {
  if (n === -1) return unlimited;
  return `${n.toLocaleString("en-US")} ${n === 1 ? singular : plural}`;
}

export function planFeatureBullets(plan: Pick<PlanView, "entitlements" | "supportTier">): string[] {
  const e = plan.entitlements;
  const bullets: string[] = [];

  bullets.push(e.dossierAccess === "FULL"
    ? "Full dossier access (including workspace-private dossiers)"
    : "Public dossiers");

  const registrations = num(e, "ventureRegistrations");
  if (registrations !== 0) bullets.push(limitText(registrations, "venture registration", "venture registrations", "Unlimited venture registrations"));

  const runs = num(e, "researchRunsPerMonth");
  if (runs === -1) bullets.push("Unlimited AI research runs per month");
  else if (runs > 0) bullets.push(`${runs.toLocaleString("en-US")} AI research ${runs === 1 ? "run" : "runs"} per month`);

  const watchlists = num(e, "watchlists");
  if (watchlists !== 0) bullets.push(limitText(watchlists, "watchlist", "watchlists", "Unlimited watchlists"));

  if (flag(e, "alerts")) bullets.push("Watchlist alerts");
  if (flag(e, "reportExport")) bullets.push("Report export");
  if (flag(e, "comparativeResearch")) bullets.push("Comparative report diffing");

  const savedSearches = num(e, "savedSearches");
  if (savedSearches === -1) bullets.push("Unlimited saved searches");
  else if (savedSearches > 0) bullets.push(limitText(savedSearches, "saved search", "saved searches", "Unlimited saved searches"));

  if (flag(e, "priorityCollection")) bullets.push("Priority collection queue");
  if (flag(e, "researchRooms")) bullets.push("Research rooms");
  if (flag(e, "rolePermissions")) bullets.push("Team roles and permissions");
  if (flag(e, "auditExports")) bullets.push("Workspace audit export");

  if (flag(e, "apiAccess")) {
    const calls = num(e, "apiMonthlyCalls");
    if (calls === -1) bullets.push("API access (unlimited calls)");
    else if (calls > 0) bullets.push(`API access (${calls.toLocaleString("en-US")} calls/month)`);
    else bullets.push("API access");
  }

  const seats = num(e, "seats");
  if (seats !== 0) bullets.push(limitText(seats, "seat", "seats", "Unlimited seats"));
  if (flag(e, "ssoScim")) bullets.push("SSO and SCIM");
  if (plan.supportTier === "DEDICATED") bullets.push("Dedicated support");

  return bullets;
}
