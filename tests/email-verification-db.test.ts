// Re-send verification link against a real PostgreSQL database.
import { afterEach, expect, test } from "bun:test";

const { db } = await import("@/lib/db");
const { emailHash } = await import("@/lib/auth/session");
const { requestVerificationEmail } = await import("@/lib/auth/service");

const createdUserIds: string[] = [];
const createdEmails: string[] = [];
const originalResend = process.env.RESEND_API_KEY;

afterEach(async () => {
  if (originalResend === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalResend;
  await db.verificationToken.deleteMany({ where: { identifier: { in: createdEmails.splice(0) } } });
  await db.user.deleteMany({ where: { id: { in: createdUserIds.splice(0) } } });
});

async function makeUser(verified: boolean) {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const email = `verify-${suffix}@test.local`;
  const user = await db.user.create({
    data: {
      email,
      emailHash: emailHash(email),
      passwordHash: "not-used",
      emailVerifiedAt: verified ? new Date() : null,
    },
  });
  createdUserIds.push(user.id);
  createdEmails.push(email);
  return { user, email };
}

test("re-sending replaces the previous link and is enumeration-safe", async () => {
  // Never touch the network: no provider configured means delivery is skipped.
  delete process.env.RESEND_API_KEY;
  const { email } = await makeUser(false);

  await requestVerificationEmail({ email });
  const first = await db.verificationToken.findMany({ where: { identifier: email, action: "VERIFY_EMAIL" } });
  expect(first).toHaveLength(1);
  expect(first[0].usedAt).toBeNull();
  expect(first[0].expires.getTime()).toBeGreaterThan(Date.now());

  await requestVerificationEmail({ email: `  ${email.toUpperCase()}  ` });
  const second = await db.verificationToken.findMany({ where: { identifier: email, action: "VERIFY_EMAIL" } });
  expect(second).toHaveLength(1);
  expect(second[0].tokenHash).not.toBe(first[0].tokenHash);

  // Unknown address: success response, nothing stored.
  const unknown = `unknown-${Date.now()}@test.local`;
  createdEmails.push(unknown);
  await expect(requestVerificationEmail({ email: unknown })).resolves.toEqual({ sent: true });
  expect(await db.verificationToken.count({ where: { identifier: unknown } })).toBe(0);

  // Already verified: no new link.
  const verified = await makeUser(true);
  await requestVerificationEmail({ email: verified.email });
  expect(await db.verificationToken.count({ where: { identifier: verified.email } })).toBe(0);
});

test("an invalid address is rejected before any work", async () => {
  await expect(requestVerificationEmail({ email: "not-an-email" })).rejects.toThrow();
});
