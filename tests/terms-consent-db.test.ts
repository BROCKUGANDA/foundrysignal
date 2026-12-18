// Terms acceptance for accounts created outside the registration form.
import { afterEach, expect, test } from "bun:test";

const { db } = await import("@/lib/db");
const { emailHash } = await import("@/lib/auth/session");
const { acceptTerms, getAccountState } = await import("@/lib/auth/service");
const { TERMS_VERSION } = await import("@/lib/contracts/terms");

const createdUserIds: string[] = [];

afterEach(async () => {
  await db.auditEvent.deleteMany({ where: { actorId: { in: createdUserIds } } });
  await db.user.deleteMany({ where: { id: { in: createdUserIds.splice(0) } } });
});

async function makeUser() {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const email = `terms-${suffix}@test.local`;
  const user = await db.user.create({
    data: { email, emailHash: emailHash(email), passwordHash: "not-used" },
  });
  createdUserIds.push(user.id);
  return user;
}

test("records acceptance only for the current terms version", async () => {
  const user = await makeUser();
  expect((await getAccountState(user.id)).termsAccepted).toBe(false);

  await expect(acceptTerms(user.id, { termsVersion: "1999-01-01" })).rejects.toThrow(/Terms have changed/);
  expect((await getAccountState(user.id)).termsAccepted).toBe(false);

  const state = await acceptTerms(user.id, { termsVersion: TERMS_VERSION });
  expect(state.termsAccepted).toBe(true);
  expect(state.termsVersion).toBe(TERMS_VERSION);

  const stored = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  expect(stored.termsAcceptedAt).toBeInstanceOf(Date);
  expect(stored.termsVersion).toBe(TERMS_VERSION);
  expect(await db.auditEvent.count({ where: { actorId: user.id, action: "TERMS_ACCEPT" } })).toBe(1);
});
