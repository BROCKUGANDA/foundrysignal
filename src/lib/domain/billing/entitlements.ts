// Entitlement resolution — server-side plan limits for a workspace.
//
// Plans carry entitlements as JSON data on Plan.entitlementsJson; this module
// is the only place that parses it. Rules:
//   1. A valid ACTIVE/TRIALING subscription (currentPeriodEnd unset or in the
//      future) wins. Expired, past_due, canceled, or inactive-plan rows fall
//      back to the Explorer plan. An expired newer row never masks an older
//      valid row.
//   2. Corrupt entitlementsJson never throws: it parses to {} and every limit
//      resolves to its most restrictive value (0 = not included).
//   3. Numeric limits: -1 = unlimited, 0 = capability not included, n > 0 = cap.
//      Booleans: true = included, false = not included.
//
// Enforcement belongs in API routes / domain services — never in client UI.

import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import type { AuthContext } from "@/lib/auth/context";
import { ensurePlans, type SupportTier } from "./plans";

export type Entitlements = Record<string, unknown>;

const UNLIMITED = -1;

function parseEntitlements(json: string | null | undefined): Entitlements {
  try {
    const value = JSON.parse(json ?? "{}") as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Entitlements;
    }
    return {};
  } catch {
    return {};
  }
}

/** Coerces an entitlement value to a numeric limit. Absent/corrupt -> 0. */
export function planLimit(entitlements: Entitlements, key: string): number {
  const value = entitlements[key];
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return Math.trunc(n);
    return 0;
  }
  if (typeof value === "boolean") return value ? UNLIMITED : 0;
  return 0;
}

/** True when the entitlement grants the capability (any non-zero/non-false value). */
function entitlementGranted(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    // Fail closed on any string form of false, however it is spelled —
    // "false", "0", "no", "off", "none", "roadmap", non-finite numbers all
    // mean not included.
    const v = value.trim().toUpperCase();
    return !(v === "" || v === "FALSE" || v === "0" || v === "NO" || v === "OFF" || v === "NONE" || v === "ROADMAP" || v === "NAN" || v === "INFINITY" || v === "-INFINITY");
  }
  return false;
}

/** True when the workspace plan grants a boolean/numeric entitlement. */
export function isEntitled(entitlements: Entitlements, key: string): boolean {
  return entitlementGranted(entitlements[key]);
}

/** API/integration access (developer keys + outbound webhooks). */
export function hasPaidIntegrationAccess(entitlements: Entitlements): boolean {
  // apiAccess is a boolean capability; planLimit(true) is -1 (unlimited), so
  // use the capability check rather than comparing the limit to > 0.
  return isEntitled(entitlements, "apiAccess") && planLimit(entitlements, "apiMonthlyCalls") > 0;
}

/** Dossier visibility capability: only an explicit FULL grants private dossiers. */
export function dossierAccessLevel(entitlements: Entitlements): "PUBLIC" | "FULL" {
  return entitlements.dossierAccess === "FULL" ? "FULL" : "PUBLIC";
}

interface ResolvedPlan {
  code: string;
  name: string;
  monthlyPriceMicros: number;
  supportTier: SupportTier;
  entitlements: Entitlements;
  /** The subscription that granted this plan, or null for the Explorer fallback. */
  subscription: { status: string; currentPeriodEnd: Date | null; provider: string; cancelAtPeriodEnd: boolean } | null;
}

async function findExplorerPlan() {
  let plan = await db.plan.findFirst({ where: { code: "EXPLORER", active: true } });
  if (!plan) {
    // Never-seeded EXPLORER (e.g. fresh DB): try to seed now. If that fails we
    // degrade to deny — empty entitlements below — instead of a 500.
    try {
      await ensurePlans();
      plan = await db.plan.findFirst({ where: { code: "EXPLORER", active: true } });
    } catch (err) {
      console.error(
        JSON.stringify({ level: "error", msg: "Explorer plan unavailable; denying entitlements", error: err instanceof Error ? err.message : String(err) })
      );
      plan = null;
    }
  }
  return plan;
}

async function resolvePlan(workspaceId: string): Promise<ResolvedPlan> {
  const now = new Date();
  const subscriptions = await db.subscription.findMany({
    where: {
      workspaceId,
      status: { in: ["ACTIVE", "TRIALING"] },
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gte: now } }],
    },
    orderBy: { createdAt: "desc" },
  });

  // Choose the valid row with the latest period end; a null end is indefinite.
  const ordered = [...subscriptions].sort((a, b) => {
    const aEnd = a.currentPeriodEnd ? a.currentPeriodEnd.getTime() : Number.MAX_SAFE_INTEGER;
    const bEnd = b.currentPeriodEnd ? b.currentPeriodEnd.getTime() : Number.MAX_SAFE_INTEGER;
    if (bEnd !== aEnd) return bEnd - aEnd;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });

  if (ordered.length > 0) {
    const plans = await db.plan.findMany({
      where: { id: { in: [...new Set(ordered.map((s) => s.planId))] }, active: true },
    });
    const byId = new Map(plans.map((p) => [p.id, p]));
    for (const subscription of ordered) {
      const plan = byId.get(subscription.planId);
      if (!plan) continue;
      return {
        code: plan.code,
        name: plan.name,
        monthlyPriceMicros: plan.monthlyPriceMicros,
        supportTier: plan.supportTier === "DEDICATED" ? "DEDICATED" : "STANDARD",
        entitlements: parseEntitlements(plan.entitlementsJson),
        subscription: {
          status: subscription.status,
          currentPeriodEnd: subscription.currentPeriodEnd,
          provider: subscription.provider,
          cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        },
      };
    }
  }

  const explorer = await findExplorerPlan();
  return {
    code: explorer?.code ?? "EXPLORER",
    name: explorer?.name ?? "Explorer",
    monthlyPriceMicros: explorer?.monthlyPriceMicros ?? 0,
    supportTier: explorer?.supportTier === "DEDICATED" ? "DEDICATED" : "STANDARD",
    entitlements: parseEntitlements(explorer?.entitlementsJson),
    subscription: null,
  };
}

/** The caller workspace's effective entitlements (Explorer fallback applied). */
export async function getEntitlements(workspaceId: string): Promise<Entitlements> {
  return (await resolvePlan(workspaceId)).entitlements;
}

export interface CurrentPlan {
  code: string;
  name: string;
  monthlyPriceMicros: number;
  enterprise: boolean;
  supportTier: SupportTier;
  entitlements: Entitlements;
  /** null when the workspace rides the free Explorer fallback. */
  subscription: {
    status: string;
    currentPeriodEnd: string | null;
    provider: string;
    cancelAtPeriodEnd: boolean;
  } | null;
}

/** The caller workspace's effective plan (Explorer fallback applied). */
export async function currentPlan(workspaceId: string): Promise<CurrentPlan> {
  const resolved = await resolvePlan(workspaceId);
  return {
    code: resolved.code,
    name: resolved.name,
    monthlyPriceMicros: resolved.monthlyPriceMicros,
    enterprise: resolved.monthlyPriceMicros < 0,
    supportTier: resolved.supportTier,
    entitlements: resolved.entitlements,
    subscription: resolved.subscription
      ? {
          status: resolved.subscription.status,
          currentPeriodEnd: resolved.subscription.currentPeriodEnd?.toISOString() ?? null,
          provider: resolved.subscription.provider,
          cancelAtPeriodEnd: resolved.subscription.cancelAtPeriodEnd,
        }
      : null,
  };
}

/**
 * Boolean/feature gate. Throws 402 PAYMENT_REQUIRED when the workspace's plan
 * does not include `key`.
 */
export async function requireEntitlement(ctx: AuthContext, key: string, message?: string): Promise<void> {
  const entitlements = await getEntitlements(ctx.workspaceId);
  if (!isEntitled(entitlements, key)) {
    throw new ApiHttpError(
      "PAYMENT_REQUIRED",
      message ?? `Your plan does not include ${key}. Upgrade your plan to unlock it.`,
      false,
      { feature: key },
    );
  }
}

/**
 * Metered/limited gate. Throws 402 PAYMENT_REQUIRED when the plan does not
 * include the capability at all (limit 0). Otherwise returns the numeric limit
 * — -1 means unlimited, n > 0 is the cap the caller must enforce.
 */
export async function assertPlanAllows(ctx: AuthContext, capability: string): Promise<number> {
  const entitlements = await getEntitlements(ctx.workspaceId);
  const limit = planLimit(entitlements, capability);
  if (limit === 0) {
    throw new ApiHttpError(
      "PAYMENT_REQUIRED",
      `Your plan does not include ${capability}. Upgrade your plan to unlock it.`,
      false,
      { feature: capability },
    );
  }
  return limit;
}
