import { describe, expect, test } from "bun:test";
import { ENTITLEMENT_CATALOG, formatEntitlementValue } from "../src/lib/domain/billing/entitlement-catalog";
import { PLAN_SEED } from "../src/lib/domain/billing/plans";
import { planFeatureBullets } from "../src/lib/domain/billing/plan-copy";

const catalogKeys = ENTITLEMENT_CATALOG.map((entry) => entry.key);

describe("entitlement catalog parity", () => {
  test("has 16 unique keys", () => {
    expect(ENTITLEMENT_CATALOG).toHaveLength(16);
    expect(new Set(catalogKeys).size).toBe(16);
  });

  test("every plan has exactly the catalog keys", () => {
    for (const plan of PLAN_SEED) {
      const planKeys = Object.keys(plan.entitlements);
      expect(new Set(planKeys)).toEqual(new Set(catalogKeys));
      expect(planKeys).toHaveLength(catalogKeys.length);
    }
  });

  test("formats values consistently for the matrix", () => {
    expect(formatEntitlementValue("dossierAccess", "FULL")).toBe("Full");
    expect(formatEntitlementValue("dossierAccess", "PUBLIC")).toBe("Public");
    expect(formatEntitlementValue("alerts", true)).toBe("Included");
    expect(formatEntitlementValue("alerts", false)).toBe("—");
    expect(formatEntitlementValue("ventureRegistrations", -1)).toBe("Unlimited");
    expect(formatEntitlementValue("ventureRegistrations", 100)).toBe("100");
    expect(formatEntitlementValue("savedSearches", 0)).toBe("—");
    expect(formatEntitlementValue("apiMonthlyCalls", 50_000)).toBe("50,000");
  });

  test("planFeatureBullets never advertise disabled capabilities", () => {
    const booleanBullets: Array<[string, string]> = [
      ["alerts", "Watchlist alerts"],
      ["reportExport", "Report export"],
      ["comparativeResearch", "Comparative report diffing"],
      ["priorityCollection", "Priority collection queue"],
      ["researchRooms", "Research rooms"],
      ["rolePermissions", "Team roles and permissions"],
      ["auditExports", "Workspace audit export"],
      ["ssoScim", "SSO and SCIM"],
    ];
    for (const plan of PLAN_SEED) {
      const bullets = planFeatureBullets(plan);
      for (const [key, label] of booleanBullets) {
        const enabled = plan.entitlements[key] === true;
        if (enabled) expect(bullets).toContain(label);
        else expect(bullets).not.toContain(label);
      }
      const apiEnabled = plan.entitlements.apiAccess === true;
      expect(bullets.some((b) => b.startsWith("API access"))).toBe(apiEnabled);
      const saved = Number(plan.entitlements.savedSearches);
      expect(bullets.some((b) => b.includes("saved search"))).toBe(saved !== 0);
      const seats = Number(plan.entitlements.seats);
      expect(bullets.some((b) => b.includes("seat"))).toBe(seats !== 0);
    }
  });
});
