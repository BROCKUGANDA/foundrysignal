// Account data export against a real PostgreSQL database: own data in,
// credentials out.
import { afterEach, expect, test } from "bun:test";

const { db } = await import("@/lib/db");
const { emailHash } = await import("@/lib/auth/session");
const { exportAccountData } = await import("@/lib/domain/account/export");

const createdUserIds: string[] = [];
const createdWorkspaceIds: string[] = [];

afterEach(async () => {
  await db.user.deleteMany({ where: { id: { in: createdUserIds.splice(0) } } });
  await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds.splice(0) } } });
});

async function fixture() {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const email = `export-${suffix}@test.local`;
  const user = await db.user.create({
    data: {
      email,
      emailHash: emailHash(email),
      passwordHash: "super-secret-password-hash",
      termsAcceptedAt: new Date(),
      termsVersion: "test-version",
    },
  });
  createdUserIds.push(user.id);

  const ws = await db.workspace.create({ data: { name: `Export ${suffix}`, slug: `export-${suffix}` } });
  createdWorkspaceIds.push(ws.id);
  await db.membership.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER" } });
  await db.session.create({
    data: { userId: user.id, tokenHash: "super-secret-session-token-hash", expiresAt: new Date(Date.now() + 3600_000) },
  });
  await db.walletAccount.create({ data: { userId: user.id, address: `wallet-${suffix}`, label: "primary" } });
  await db.practiceTransaction.create({
    data: {
      userId: user.id,
      network: "devnet",
      wallet: `wallet-${suffix}`,
      destination: `wallet-${suffix}`,
      lamports: 123_456_789n,
      blockhash: "test-blockhash",
      lastValidBlockHeight: 999n,
    },
  });
  await db.onchainAttestation.create({
    data: {
      userId: user.id,
      chain: "SOLANA",
      network: "devnet",
      wallet: `wallet-${suffix}`,
      digest: `0x${"ab".repeat(32)}`,
      kind: 1,
      uriHash: `0x${"cd".repeat(32)}`,
    },
  });
  return { user, ws, suffix };
}

test("exports the caller's own data without any credential material", async () => {
  const { user, ws } = await fixture();
  const data = await exportAccountData(user.id);
  const json = JSON.stringify(data);

  expect(data.account.email).toBe(user.email);
  expect(data.memberships.map((m) => m.workspaceId)).toContain(ws.id);
  expect(data.wallets).toHaveLength(1);
  expect(data.sessions).toHaveLength(1);
  expect(data.practiceTransactions[0].lamports).toBe("123456789");
  expect(data.attestations).toHaveLength(1);

  // Credentials never leave the database.
  expect(json).not.toContain("super-secret-password-hash");
  expect(json).not.toContain("super-secret-session-token-hash");
  expect(json).not.toContain("tokenHash");
  expect(json).not.toContain("passwordHash");
  expect(json).not.toContain("secretCiphertext");
});

test("an unknown account is rejected", async () => {
  await expect(exportAccountData("no-such-user")).rejects.toThrow(/not found/i);
});
