/**
 * Sign In With Solana (SIWS) — server-side challenge, verification and wallet
 * linking.
 *
 * Security model:
 *  - The exact message a wallet signs is built and stored server-side. The
 *    verifier compares the returned bytes to that message; a client-supplied
 *    copy is never trusted as the source of truth.
 *  - The challenge is bound to one address, one domain, one chain and a
 *    5-minute expiry. `usedAt` is the single-use replay guard and is consumed
 *    with a conditional update, so two concurrent verifications cannot both win.
 *  - Signatures are checked locally with Ed25519 (WebCrypto via @solana/kit).
 *    No RPC call, no transaction, no fee.
 *  - Linking requires an authenticated session. A wallet that is not linked
 *    cannot create an account here: accounts stay email/password recoverable.
 */

import { randomBytes } from "node:crypto";
import {
  address,
  assertOffchainMessageV1Equal,
  getBase64Encoder,
  getOffchainMessageDecoder,
  getPublicKeyFromAddress,
  getUtf8Encoder,
  signatureBytes,
  verifyOffchainMessageEnvelope,
  verifySignature,
  type OffchainMessageBytes,
} from "@solana/kit";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { recordAudit } from "@/lib/domain/shared/audit";
import { isValidSolanaAddress } from "@/lib/providers/solana";
import { createSession, resolveSession } from "./session";
import { issueMfaChallenge } from "./mfa";

export const SIWS_STATEMENT =
  "Sign in to FoundrySignal. This request proves you control this wallet, costs nothing and submits no transaction.";
export const SIWS_CHALLENGE_TTL_MS = 5 * 60 * 1000;

export const SIWS_CHAIN_IDS = ["mainnet", "devnet", "testnet", "localnet"] as const;
export type SiwsChainId = (typeof SIWS_CHAIN_IDS)[number];

/** Cluster advertised in the signed message. Defaults to mainnet. */
export function siwsChainId(): SiwsChainId {
  const cluster = (process.env.SOLANA_CLUSTER ?? "mainnet").trim().toLowerCase();
  if (cluster.includes("devnet")) return "devnet";
  if (cluster.includes("testnet")) return "testnet";
  if (cluster.includes("local")) return "localnet";
  return "mainnet";
}

export interface SiwsMessageInput {
  domain: string;
  address: string;
  nonce: string;
  uri: string;
  chainId: SiwsChainId;
  issuedAt: Date;
  expirationTime: Date;
  statement?: string;
}

const DOMAIN_PATTERN = /^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/;
const NONCE_PATTERN = /^[A-Za-z0-9]{8,64}$/;

/**
 * Builds the exact SIWS message (Phantom sign-in-with-solana ABNF, maximal
 * field subset this platform uses). Pure and deterministic: the verifier
 * rebuilds the same bytes from stored fields.
 */
export function buildSiwsMessage(input: SiwsMessageInput): string {
  const { domain, address, nonce, uri, chainId, issuedAt, expirationTime } = input;
  const statement = input.statement ?? SIWS_STATEMENT;

  if (!DOMAIN_PATTERN.test(domain)) throw new Error("Invalid SIWS domain.");
  if (!NONCE_PATTERN.test(nonce)) throw new Error("SIWS nonce must be 8-64 alphanumeric characters.");
  if (/[\r\n]/.test(statement)) throw new Error("SIWS statement must not contain newlines.");
  if (statement.trim().length === 0) throw new Error("SIWS statement is required.");
  if (!SIWS_CHAIN_IDS.includes(chainId)) throw new Error("Invalid SIWS chain id.");
  if (!isValidSolanaAddress(address)) throw new Error("Invalid Solana address.");

  let parsedUri: URL;
  try {
    parsedUri = new URL(uri);
  } catch {
    throw new Error("Invalid SIWS URI.");
  }
  if (parsedUri.protocol !== "https:" && parsedUri.protocol !== "http:") {
    throw new Error("SIWS URI must be http(s).");
  }
  if (!(issuedAt instanceof Date) || Number.isNaN(issuedAt.getTime())) throw new Error("Invalid issued-at.");
  if (!(expirationTime instanceof Date) || Number.isNaN(expirationTime.getTime())) {
    throw new Error("Invalid expiration time.");
  }
  if (expirationTime.getTime() <= issuedAt.getTime()) throw new Error("Expiration must follow issued-at.");

  return [
    `${domain} wants you to sign in with your Solana account:`,
    address,
    "",
    statement,
    "",
    `URI: ${parsedUri.toString()}`,
    "Version: 1",
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt.toISOString()}`,
    `Expiration Time: ${expirationTime.toISOString()}`,
  ].join("\n");
}

export interface SiwsSignatureInput {
  address: string;
  message: string;
  /** base64 Ed25519 signature (64 bytes). */
  signature: string;
  /** base64 bytes the wallet says it signed; must equal `message` exactly. */
  signedMessage?: string;
}

function decodeBase64(value: string, label: string): Uint8Array {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) {
    throw new ApiHttpError("VALIDATION_FAILED", `${label} is required.`, false);
  }
  try {
    return Uint8Array.from(getBase64Encoder().encode(value));
  } catch {
    throw new ApiHttpError("VALIDATION_FAILED", `${label} must be base64.`, false);
  }
}

const OFFCHAIN_PREFIX = Uint8Array.from([0xff, ...new TextEncoder().encode("solana offchain")]);

function isOffchainMessage(bytes: Uint8Array): boolean {
  if (bytes.length < OFFCHAIN_PREFIX.length) return false;
  return OFFCHAIN_PREFIX.every((byte, index) => bytes[index] === byte);
}

/**
 * Verifies an Ed25519 signature over the server-built SIWS message. Accepts
 * both raw `solana:signMessage` output and version-1 offchain message
 * envelopes (`solana:signOffchainMessage`), which hardware wallets can sign.
 * Throws on mismatch; returns nothing on success.
 */
export async function verifySiwsSignature(input: SiwsSignatureInput): Promise<void> {
  if (!isValidSolanaAddress(input.address)) {
    throw new ApiHttpError("VALIDATION_FAILED", "A valid Solana address is required.", false);
  }

  const signature = decodeBase64(input.signature, "signature");
  if (signature.length !== 64) {
    throw new ApiHttpError("VALIDATION_FAILED", "Signature must be 64 bytes.", false);
  }

  if (input.signedMessage) {
    const signedBytes = decodeBase64(input.signedMessage, "signedMessage");
    if (isOffchainMessage(signedBytes)) {
      try {
        const received = getOffchainMessageDecoder().decode(signedBytes);
        if (received.version !== 1) {
          throw new ApiHttpError("FORBIDDEN", `Expected an offchain message v1, got v${received.version}.`, false);
        }
        assertOffchainMessageV1Equal(received, {
          version: 1,
          requiredSignatories: [{ address: address(input.address) }],
          content: input.message,
        });
        await verifyOffchainMessageEnvelope({
          content: signedBytes as unknown as OffchainMessageBytes,
          signatures: { [input.address]: signatureBytes(signature) },
        });
        return;
      } catch (err) {
        if (err instanceof ApiHttpError) throw err;
        throw new ApiHttpError("FORBIDDEN", "Offchain message verification failed.", false);
      }
    }

    let signedText: string;
    try {
      signedText = new TextDecoder("utf-8", { fatal: true }).decode(signedBytes);
    } catch {
      throw new ApiHttpError("FORBIDDEN", "The signed message is not valid UTF-8.", false);
    }
    if (signedText !== input.message) {
      throw new ApiHttpError("FORBIDDEN", "The signed message does not match the challenge.", false);
    }
  }

  let ok = false;
  try {
    const publicKey = await getPublicKeyFromAddress(address(input.address));
    ok = await verifySignature(
      publicKey,
      signatureBytes(signature),
      getUtf8Encoder().encode(input.message),
    );
  } catch {
    ok = false;
  }
  if (!ok) throw new ApiHttpError("FORBIDDEN", "Wallet signature verification failed.", false);
}

export interface CreatedWalletChallenge {
  nonce: string;
  message: string;
  domain: string;
  uri: string;
  chainId: SiwsChainId;
  expiresAt: string;
}

/**
 * Issues a single-use challenge for a connected wallet address. `origin` must
 * be the deployment's canonical origin (never an unvalidated Host header in
 * production); it is embedded in the signed message so a signature collected
 * on another site cannot be replayed here.
 */
export async function createWalletChallenge(input: {
  address: string;
  origin: string;
  userId?: string | null;
}): Promise<CreatedWalletChallenge> {
  if (!isValidSolanaAddress(input.address)) {
    throw new ApiHttpError("VALIDATION_FAILED", "A valid Solana wallet address is required.", false);
  }

  let origin: URL;
  try {
    origin = new URL(input.origin);
  } catch {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "NEXT_PUBLIC_SITE_URL must be an absolute URL.", false);
  }
  if (origin.protocol !== "https:" && origin.protocol !== "http:") {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "NEXT_PUBLIC_SITE_URL must be http(s).", false);
  }

  const nonce = randomBytes(16).toString("hex");
  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + SIWS_CHALLENGE_TTL_MS);
  const uri = `${origin.origin}/auth`;
  const chainId = siwsChainId();
  const message = buildSiwsMessage({
    domain: origin.host,
    address: input.address,
    nonce,
    uri,
    chainId,
    issuedAt,
    expirationTime: expiresAt,
  });

  await db.walletChallenge.create({
    data: {
      nonce,
      address: input.address,
      domain: origin.host,
      uri,
      chainId,
      message,
      purpose: input.userId ? "LINK" : "SIGN_IN",
      userId: input.userId ?? null,
      expiresAt,
    },
  });

  // Bounded cleanup: challenges have no value after an hour past expiry.
  void db.walletChallenge
    .deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 60 * 60 * 1000) } } })
    .catch(() => undefined);

  return { nonce, message, domain: origin.host, uri, chainId, expiresAt: expiresAt.toISOString() };
}

export interface VerifiedWallet {
  walletId: string;
  address: string;
  userId: string;
  linkedNow: boolean;
  signedIn: boolean;
  mfaRequired: boolean;
  mfaChallenge: string | null;
}

/**
 * Verifies the challenge, consumes it exactly once, then links the wallet to
 * the signed-in account (LINK) or starts a session for the wallet's owner
 * (SIGN_IN). A wallet must already be linked to sign in; this route never
 * creates an account.
 */
export async function verifyWalletChallenge(input: {
  nonce: string;
  address: string;
  signature: string;
  signedMessage?: string;
}): Promise<VerifiedWallet> {
  if (!/^[a-f0-9]{32}$/.test(input.nonce)) {
    throw new ApiHttpError("VALIDATION_FAILED", "Unknown or malformed challenge.", false);
  }
  if (!isValidSolanaAddress(input.address)) {
    throw new ApiHttpError("VALIDATION_FAILED", "A valid Solana wallet address is required.", false);
  }

  const challenge = await db.walletChallenge.findUnique({ where: { nonce: input.nonce } });
  if (!challenge || challenge.usedAt || challenge.expiresAt.getTime() <= Date.now()) {
    throw new ApiHttpError("NOT_FOUND", "This sign-in challenge is unknown or has expired. Request a new one.", false);
  }
  if (challenge.address !== input.address) {
    throw new ApiHttpError("FORBIDDEN", "This challenge was issued for a different wallet.", false);
  }

  await verifySiwsSignature({
    address: input.address,
    message: challenge.message,
    signature: input.signature,
    signedMessage: input.signedMessage,
  });

  const session = await resolveSession();
  if (challenge.purpose === "LINK" && (!session || session.userId !== challenge.userId)) {
    throw new ApiHttpError("FORBIDDEN", "This linking challenge belongs to a different session.", false);
  }

  const consumed = await db.walletChallenge.updateMany({
    where: { id: challenge.id, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (consumed.count !== 1) {
    throw new ApiHttpError("CONFLICT", "This sign-in challenge was already used.", false);
  }

  const existing = await db.walletAccount.findUnique({ where: { address: input.address } });

  if (existing) {
    if (session && session.userId !== existing.userId && challenge.purpose === "LINK") {
      throw new ApiHttpError("FORBIDDEN", "This wallet is linked to another account.", false);
    }
    const owner = await db.user.findUnique({ where: { id: existing.userId }, select: { status: true } });
    if (!owner || owner.status !== "ACTIVE") {
      throw new ApiHttpError("FORBIDDEN", "This account is not active.", false);
    }
    await db.walletAccount.update({ where: { id: existing.id }, data: { lastUsedAt: new Date() } });
    const needsNewSession = !session || session.userId !== existing.userId;
    if (needsNewSession) {
      // A wallet signature is one factor, not two. Accounts with TOTP must
      // still exchange the second factor before a session is created.
      const mfaChallenge = await issueMfaChallenge(existing.userId, "Wallet signature verified");
      if (mfaChallenge) {
        return {
          walletId: existing.id,
          address: input.address,
          userId: existing.userId,
          linkedNow: false,
          signedIn: false,
          mfaRequired: true,
          mfaChallenge,
        };
      }
      await createSession(existing.userId);
    }
    await recordAudit({
      actorId: existing.userId,
      action: "WALLET_SIGN_IN",
      targetType: "WALLET",
      targetId: existing.id,
      summary: `Wallet ${input.address} signed in`,
      metadata: { address: input.address, nonce: input.nonce },
    });
    return {
      walletId: existing.id,
      address: input.address,
      userId: existing.userId,
      linkedNow: false,
      signedIn: true,
      mfaRequired: false,
      mfaChallenge: null,
    };
  }

  if (!session) {
    throw new ApiHttpError(
      "NOT_FOUND",
      "This wallet is not linked to an account. Sign in with email or a provider, then link it in Settings → Security.",
      false,
      { reason: "WALLET_NOT_LINKED", address: input.address },
    );
  }

  const created = await db.walletAccount.create({
    data: { address: input.address, userId: session.userId },
  });
  await recordAudit({
    actorId: session.userId,
    action: "WALLET_LINKED",
    targetType: "WALLET",
    targetId: created.id,
    summary: `Linked Solana wallet ${input.address}`,
    metadata: { address: input.address },
  });
  return {
    walletId: created.id,
    address: input.address,
    userId: session.userId,
    linkedNow: true,
    signedIn: true,
    mfaRequired: false,
    mfaChallenge: null,
  };
}

export interface LinkedWallet {
  id: string;
  address: string;
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listWallets(userId: string): Promise<LinkedWallet[]> {
  const wallets = await db.walletAccount.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
  });
  return wallets.map((wallet) => ({
    id: wallet.id,
    address: wallet.address,
    label: wallet.label,
    createdAt: wallet.createdAt.toISOString(),
    lastUsedAt: wallet.lastUsedAt?.toISOString() ?? null,
  }));
}

/** Removes a linked wallet. The account keeps its email/password sign-in. */
export async function unlinkWallet(input: { userId: string; walletId: string }): Promise<void> {
  const wallet = await db.walletAccount.findFirst({ where: { id: input.walletId, userId: input.userId } });
  if (!wallet) throw new ApiHttpError("NOT_FOUND", "Wallet not found for this account.", false);
  await db.walletAccount.delete({ where: { id: wallet.id } });
  await recordAudit({
    actorId: input.userId,
    action: "WALLET_UNLINKED",
    targetType: "WALLET",
    targetId: wallet.id,
    summary: `Unlinked Solana wallet ${wallet.address}`,
    metadata: { address: wallet.address },
  });
}
