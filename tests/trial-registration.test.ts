import { afterAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { TERMS_VERSION } from "@/lib/contracts/terms";

// Registration creates a server-side session and writes the HttpOnly cookie via
// next/headers; outside a Next request scope we provide a no-op cookie jar.
mock.module("next/headers", () => ({
  cookies: async () => ({ set() {}, get() { return undefined; }, delete() {} }),
}));
const { registerUser } = await import("@/lib/auth/service");

const suffix = randomBytes(6).toString("hex");
const email = `trial-${suffix}@test.local`;
let userId = "";
let workspaceId = "";

afterAll(async () => {
  if (workspaceId) {
    await db.subscription.deleteMany({ where: { workspaceId } });
    await db.membershipInvitation.deleteMany({ where: { workspaceId } });
  }
  if (userId) {
    await db.auditEvent.deleteMany({ where: { actorId: userId } });
  }
  await db.verificationToken.deleteMany({ where: { identifier: { in: [email, ...(userId ? [userId] : [])] } } });
  if (workspaceId) await db.workspace.deleteMany({ where: { id: workspaceId } });
  if (userId) await db.user.deleteMany({ where: { id: userId } });
  await db.$disconnect();
});

describe("new account trial", () => {
  test("registration grants a 2-day RESEARCHER trial", async () => {
    const before = Date.now();
    const result = await registerUser(
      {
        email,
        password: "CorrectHorseBattery123!",
        name: "Trial Tester",
        userType: "RESEARCH_ANALYST",
        acceptTerms: true,
        termsVersion: TERMS_VERSION,
      },
      `trial-ip-${suffix}`,
    );
    userId = result.userId;
    workspaceId = result.workspaceId;

    const subscription = await db.subscription.findFirst({ where: { workspaceId } });
    expect(subscription).not.toBeNull();
    const plan = subscription ? await db.plan.findUnique({ where: { id: subscription.planId } }) : null;
    expect(plan?.code).toBe("RESEARCHER");
    expect(subscription?.status).toBe("TRIALING");
    expect(subscription?.provider).toBe("none");

    const end = subscription?.currentPeriodEnd?.getTime() ?? 0;
    const hours = (end - before) / (60 * 60 * 1000);
    expect(hours).toBeGreaterThanOrEqual(47);
    expect(hours).toBeLessThanOrEqual(49);
  });
});
