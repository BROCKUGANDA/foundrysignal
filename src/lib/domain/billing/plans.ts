// Plan catalog — configuration data, never hardcoded entitlement logic.
// Prices are integer micros (USD). Marketing copy is generated from these
// entitlements (see plan-copy.ts); server gates are the only authority.

import { db } from "@/lib/db";

export const PAID_PLAN_CODES = ["RESEARCHER", "PROFESSIONAL", "TEAM"] as const;
export type PaidPlanCode = (typeof PAID_PLAN_CODES)[number];

export type EntitlementKey =
  | "dossierAccess"
  | "ventureRegistrations"
  | "researchRunsPerMonth"
  | "watchlists"
  | "alerts"
  | "reportExport"
  | "comparativeResearch"
  | "savedSearches"
  | "priorityCollection"
  | "researchRooms"
  | "rolePermissions"
  | "auditExports"
  | "apiAccess"
  | "apiMonthlyCalls"
  | "seats"
  | "ssoScim";

export type SupportTier = "STANDARD" | "DEDICATED";

export interface PlanView {
  id: string;
  code: string;
  name: string;
  monthlyPriceMicros: number;
  currency: string;
  enterprise: boolean;
  supportTier: SupportTier;
  entitlements: Record<string, unknown>;
  sort: number;
}

interface PlanSeed {
  code: string;
  name: string;
  monthlyPriceMicros: number;
  supportTier: SupportTier;
  entitlements: Record<EntitlementKey, unknown>;
  sort: number;
}

export const PLAN_SEED: PlanSeed[] = [
  {
    code: "EXPLORER",
    name: "Explorer",
    monthlyPriceMicros: 0,
    supportTier: "STANDARD",
    entitlements: {
      dossierAccess: "PUBLIC",
      ventureRegistrations: 10,
      researchRunsPerMonth: 2,
      watchlists: 1,
      alerts: false,
      reportExport: false,
      comparativeResearch: false,
      savedSearches: 0,
      priorityCollection: false,
      researchRooms: false,
      rolePermissions: false,
      auditExports: false,
      apiAccess: false,
      apiMonthlyCalls: 0,
      seats: 1,
      ssoScim: false,
    },
    sort: 10,
  },
  {
    code: "RESEARCHER",
    name: "Researcher",
    monthlyPriceMicros: 39_000_000,
    supportTier: "STANDARD",
    entitlements: {
      dossierAccess: "FULL",
      ventureRegistrations: 100,
      researchRunsPerMonth: 25,
      watchlists: 5,
      alerts: true,
      reportExport: true,
      comparativeResearch: false,
      savedSearches: 0,
      priorityCollection: false,
      researchRooms: false,
      rolePermissions: false,
      auditExports: false,
      apiAccess: false,
      apiMonthlyCalls: 0,
      seats: 1,
      ssoScim: false,
    },
    sort: 20,
  },
  {
    code: "PROFESSIONAL",
    name: "Professional",
    monthlyPriceMicros: 99_000_000,
    supportTier: "STANDARD",
    entitlements: {
      dossierAccess: "FULL",
      ventureRegistrations: 500,
      researchRunsPerMonth: 100,
      watchlists: 20,
      alerts: true,
      reportExport: true,
      comparativeResearch: true,
      savedSearches: 50,
      priorityCollection: true,
      researchRooms: false,
      rolePermissions: false,
      auditExports: false,
      apiAccess: false,
      apiMonthlyCalls: 0,
      seats: 1,
      ssoScim: false,
    },
    sort: 30,
  },
  {
    code: "TEAM",
    name: "Team",
    monthlyPriceMicros: 299_000_000,
    supportTier: "STANDARD",
    entitlements: {
      dossierAccess: "FULL",
      ventureRegistrations: 2000,
      researchRunsPerMonth: 400,
      watchlists: 100,
      alerts: true,
      reportExport: true,
      comparativeResearch: true,
      savedSearches: 200,
      priorityCollection: true,
      researchRooms: true,
      rolePermissions: true,
      auditExports: true,
      apiAccess: true,
      apiMonthlyCalls: 50_000,
      seats: 5,
      ssoScim: false,
    },
    sort: 40,
  },
  {
    code: "ENTERPRISE",
    name: "Enterprise",
    monthlyPriceMicros: -1, // custom pricing — quoted by sales, never a made-up number
    supportTier: "DEDICATED",
    entitlements: {
      dossierAccess: "FULL",
      ventureRegistrations: -1,
      researchRunsPerMonth: -1,
      watchlists: -1,
      alerts: true,
      reportExport: true,
      comparativeResearch: true,
      savedSearches: -1,
      priorityCollection: true,
      researchRooms: true,
      rolePermissions: true,
      auditExports: true,
      apiAccess: true,
      apiMonthlyCalls: -1,
      seats: -1,
      ssoScim: true,
    },
    sort: 50,
  },
];

let ensurePlansInFlight: Promise<void> | null = null;

function isUniqueConstraintError(err: unknown): boolean {
  return !!err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002";
}

async function seedPlans(): Promise<void> {
  for (const p of PLAN_SEED) {
    try {
      await db.plan.upsert({
        where: { code: p.code },
        create: {
          code: p.code,
          name: p.name,
          monthlyPriceMicros: p.monthlyPriceMicros,
          entitlementsJson: JSON.stringify(p.entitlements),
          supportTier: p.supportTier,
          sort: p.sort,
        },
        update: {
          name: p.name,
          monthlyPriceMicros: p.monthlyPriceMicros,
          entitlementsJson: JSON.stringify(p.entitlements),
          supportTier: p.supportTier,
          sort: p.sort,
          active: true,
        },
      });
    } catch (err) {
      // Concurrent first-boot seeding can race on the unique code; the row
      // exists after the other writer commits, so the seed is still complete.
      if (!isUniqueConstraintError(err)) throw err;
    }
  }
}

/** Idempotently seeds the plan catalog. Concurrent callers share one pass. */
export async function ensurePlans(): Promise<void> {
  if (!ensurePlansInFlight) {
    ensurePlansInFlight = seedPlans().finally(() => {
      ensurePlansInFlight = null;
    });
  }
  return ensurePlansInFlight;
}

function parseEntitlementsJson(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Public catalog for the pricing page (active plans, ordered). */
export async function listActivePlans(): Promise<PlanView[]> {
  await ensurePlans();
  const rows = await db.plan.findMany({ where: { active: true }, orderBy: { sort: "asc" } });
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    monthlyPriceMicros: r.monthlyPriceMicros,
    currency: r.currency,
    enterprise: r.monthlyPriceMicros < 0,
    supportTier: r.supportTier === "DEDICATED" ? "DEDICATED" : "STANDARD",
    entitlements: parseEntitlementsJson(r.entitlementsJson),
    sort: r.sort,
  }));
}
