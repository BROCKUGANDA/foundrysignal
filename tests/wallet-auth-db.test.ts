// SIWS challenge store, single-use consumption, linking and sign-in against
// the real database. The wallet is a generated Ed25519 keypair; no RPC and no
// network.
//
// `next/headers` is mocked before the auth modules load so the service sees a
// controllable session cookie; the imports stay dynamic for that ordering.

import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { KeyPairSigner } from "@solana/kit";

let sessionToken: string | null = null;
mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "fs_session" && sessionToken ? { name, value: sessionToken } : undefined,
    set: () => {},
    delete: () => {},
  }),
}));

const { db } = await import("@/lib/db");
const wallet = await import("@/lib/auth/wallet");
const { hashPassword, sha256 } = await import("@/lib/auth/session");
const { generateKeyPairSigner, getBase64Decoder, signBytes } = await import("@solana/kit");

const EMAIL = `wallet-auth-${randomBytes(6).toString("hex")}@test.invalid`;
const ORIGIN = "https://foundrysignal.example";

let userId = "";
let accountToken = "";
const addresses: string[] = [];
let linkedSigner: Awaited<ReturnType<typeof generateKeyPairSigner>> | null = null;

function base64(bytes: Uint8Array): string {
  return getBase64Decoder().decode(bytes);
}

async function sign(signer: KeyPairSigner, message: string): Promise<string> {
  return base64(await signBytes(signer.keyPair.privateKey, new TextEncoder().encode(message)));
}

async function newSigner() {
  const signer = await generateKeyPairSigner();
  addresses.push(signer.address);
  return signer;
}

beforeAll(async () => {
  const user = await db.user.create({
    data: {
      email: EMAIL,
      emailHash: sha256(EMAIL),
      name: "Wallet Test",
      passwordHash: await hashPassword(randomBytes(16).toString("base64url")),
    },
  });
  userId = user.id;
  accountToken = randomBytes(32).toString("base64url");
  sessionToken = accountToken;
  await db.session.create({
    data: { userId, tokenHash: sha256(accountToken), expiresAt: new Date(Date.now() + 3_600_000) },
  });
});

afterAll(async () => {
  await db.auditEvent.deleteMany({ where: { actorId: userId } });
  await db.walletChallenge.deleteMany({ where: { address: { in: addresses } } });
  await db.user.deleteMany({ where: { id: userId } });
});

describe("wallet challenge lifecycle", () => {
  test("links a signed wallet to the session account and refuses replay", async () => {
    const signer = await newSigner();
    linkedSigner = signer;
    const challenge = await wallet.createWalletChallenge({ address: signer.address, origin: ORIGIN, userId });
    expect(challenge.message).toContain(signer.address);
    expect(challenge.chainId).toBe("mainnet");

    const signature = await sign(signer, challenge.message);
    const verified = await wallet.verifyWalletChallenge({
      nonce: challenge.nonce,
      address: signer.address,
      signature,
      signedMessage: base64(new TextEncoder().encode(challenge.message)),
    });
    expect(verified.userId).toBe(userId);
    expect(verified.linkedNow).toBe(true);

    const linked = await db.walletAccount.findUnique({ where: { address: signer.address } });
    expect(linked?.userId).toBe(userId);

    await expect(
      wallet.verifyWalletChallenge({ nonce: challenge.nonce, address: signer.address, signature }),
    ).rejects.toThrow(/expired/);
  });

  test("rejects a challenge presented for a different address", async () => {
    const signer = await newSigner();
    const other = await newSigner();
    const challenge = await wallet.createWalletChallenge({ address: signer.address, origin: ORIGIN, userId });
    await expect(
      wallet.verifyWalletChallenge({
        nonce: challenge.nonce,
        address: other.address,
        signature: base64(new Uint8Array(64)),
      }),
    ).rejects.toThrow(/different wallet/);
  });

  test("a LINK challenge cannot be verified without the issuing session", async () => {
    const signer = await newSigner();
    const challenge = await wallet.createWalletChallenge({ address: signer.address, origin: ORIGIN, userId });
    const signature = await sign(signer, challenge.message);
    sessionToken = null;
    await expect(
      wallet.verifyWalletChallenge({ nonce: challenge.nonce, address: signer.address, signature }),
    ).rejects.toThrow(/different session/);
    sessionToken = accountToken;
  });

  test("an unlinked wallet cannot create an account", async () => {
    const signer = await newSigner();
    const challenge = await wallet.createWalletChallenge({ address: signer.address, origin: ORIGIN });
    const signature = await sign(signer, challenge.message);
    sessionToken = null;
    await expect(
      wallet.verifyWalletChallenge({ nonce: challenge.nonce, address: signer.address, signature }),
    ).rejects.toThrow(/not linked to an account/);
    expect(await db.walletAccount.findUnique({ where: { address: signer.address } })).toBeNull();
    sessionToken = accountToken;
  });

  test("a linked wallet signs in and can be unlinked", async () => {
    expect(linkedSigner).not.toBeNull();
    const signer = linkedSigner as KeyPairSigner;
    sessionToken = null;

    const before = await db.session.count({ where: { userId } });
    const challenge = await wallet.createWalletChallenge({ address: signer.address, origin: ORIGIN });
    const verified = await wallet.verifyWalletChallenge({
      nonce: challenge.nonce,
      address: signer.address,
      signature: await sign(signer, challenge.message),
    });
    expect(verified.linkedNow).toBe(false);
    expect(verified.userId).toBe(userId);
    expect(await db.session.count({ where: { userId } })).toBe(before + 1);

    sessionToken = accountToken;
    const listed = await wallet.listWallets(userId);
    const row = listed.find((entry) => entry.address === signer.address);
    expect(row).toBeDefined();
    await wallet.unlinkWallet({ userId, walletId: row!.id });
    expect((await wallet.listWallets(userId)).some((entry) => entry.address === signer.address)).toBe(false);
  });

  test("a wallet sign-in for an MFA account stops at the second factor", async () => {
    const signer = await newSigner();
    sessionToken = accountToken;
    const linkChallenge = await wallet.createWalletChallenge({ address: signer.address, origin: ORIGIN, userId });
    await wallet.verifyWalletChallenge({
      nonce: linkChallenge.nonce,
      address: signer.address,
      signature: await sign(signer, linkChallenge.message),
    });

    await db.mfaCredential.create({
      data: {
        userId,
        secretCiphertext: "ciphertext",
        secretIv: "iv",
        secretTag: "tag",
        enabled: true,
      },
    });
    process.env.MFA_ENCRYPTION_KEY = "wallet-auth-test-mfa-key";

    try {
      sessionToken = null;
      const before = await db.session.count({ where: { userId } });
      const challenge = await wallet.createWalletChallenge({ address: signer.address, origin: ORIGIN });
      const verified = await wallet.verifyWalletChallenge({
        nonce: challenge.nonce,
        address: signer.address,
        signature: await sign(signer, challenge.message),
      });
      expect(verified.mfaRequired).toBe(true);
      expect(verified.mfaChallenge).toBeTruthy();
      expect(verified.signedIn).toBe(false);
      expect(await db.session.count({ where: { userId } })).toBe(before);
    } finally {
      delete process.env.MFA_ENCRYPTION_KEY;
      await db.mfaCredential.deleteMany({ where: { userId } });
      sessionToken = accountToken;
    }
  });
});
