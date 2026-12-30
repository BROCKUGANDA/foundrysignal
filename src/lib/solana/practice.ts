/**
 * Practice transfers on devnet/testnet.
 *
 * The server builds an unsigned system transfer and submits the wallet-signed
 * bytes. It never holds a key and never touches mainnet. The amount is capped
 * so a practice surface cannot be used to drain a funded devnet wallet in one
 * request; the chain remains the source of truth for the outcome.
 */

import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { isValidSolanaAddress } from "@/lib/providers/solana";
import { explorerTxUrl, networkProfile, practiceNetworks, type SolanaNetwork } from "./networks";
import { confirmSignature, isAmbiguousSolanaSendError, sendRawSolanaTransaction, type ConfirmationOutcome } from "./confirm";
import { assertSingleInstruction, decodeWireTransaction } from "./wire";

export const PRACTICE_MAX_LAMPORTS = 50_000_000n; // 0.05 SOL

const SYSTEM_PROGRAM = "11111111111111111111111111111111";

export interface PreparedPracticeTransfer {
  id: string;
  network: SolanaNetwork;
  wallet: string;
  destination: string;
  lamports: string;
  transaction: string;
  blockhash: string;
  lastValidBlockHeight: string;
  explorerBase: string;
}

function assertPracticeNetwork(network: string): asserts network is "devnet" | "testnet" {
  if (network !== "devnet" && network !== "testnet") {
    throw new ApiHttpError("FORBIDDEN", "Practice transfers are available on devnet and testnet only.", false);
  }
  if (!practiceNetworks().includes(network)) {
    throw new ApiHttpError(
      "CONFIGURATION_REQUIRED",
      `Practice transfers are disabled for ${network}. Set SOLANA_PRACTICE_NETWORKS to enable it.`,
      false,
    );
  }
}

/** System `Transfer` instruction (u32 tag 2, u64 lamports), built by hand to
 * avoid pulling the whole SPL/system client package for one instruction. */
export function buildSystemTransferInstruction(source: string, destination: string, lamports: bigint) {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, lamports, true);
  return {
    programAddress: address(SYSTEM_PROGRAM),
    accounts: [
      { address: address(source), role: AccountRole.WRITABLE_SIGNER },
      { address: address(destination), role: AccountRole.WRITABLE },
    ],
    data,
  };
}

/** Pure builder shared by preparation and tests: unsigned wire bytes for a
 * capped system transfer on a practice cluster. */
export function compilePracticeTransferTransaction(input: {
  wallet: string;
  destination: string;
  lamports: bigint;
  lifetime: Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0];
}): string {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(input.wallet), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(input.lifetime, m),
    (m) =>
      appendTransactionMessageInstruction(
        buildSystemTransferInstruction(input.wallet, input.destination, input.lamports),
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

/**
 * The signed bytes must be the transfer this record describes. The wallet is
 * the only signer, so checking the fee payer, the sole instruction and its
 * exact destination/amount prevents a record from being confirmed against a
 * different transaction.
 */
export function assertPracticeTransferMatches(
  signedTransaction: string,
  record: { wallet: string; destination: string; lamports: bigint },
): void {
  const wire = decodeWireTransaction(signedTransaction);
  if (wire.feePayer !== record.wallet) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction was not paid by the prepared wallet.", false);
  }
  const instruction = assertSingleInstruction(wire, "A practice transfer");
  if (instruction.program !== SYSTEM_PROGRAM || instruction.accounts.length !== 2) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction is not a system transfer.", false);
  }
  if (instruction.accounts[0] !== record.wallet || instruction.accounts[1] !== record.destination) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not match the prepared source and destination.", false);
  }
  if (instruction.data.length !== 12) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction is not a system transfer.", false);
  }
  const view = new DataView(instruction.data.buffer, instruction.data.byteOffset, instruction.data.byteLength);
  if (view.getUint32(0, true) !== 2 || view.getBigUint64(4, true) !== record.lamports) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not match the prepared amount.", false);
  }
}

export async function preparePracticeTransfer(input: {
  userId: string;
  network: string;
  wallet: string;
  destination?: string;
  lamports: bigint;
}): Promise<PreparedPracticeTransfer> {
  assertPracticeNetwork(input.network);
  if (!isValidSolanaAddress(input.wallet)) {
    throw new ApiHttpError("VALIDATION_FAILED", "A valid Solana wallet address is required.", false);
  }
  const destination = input.destination?.trim() || input.wallet;
  if (!isValidSolanaAddress(destination)) {
    throw new ApiHttpError("VALIDATION_FAILED", "Destination must be a valid Solana address.", false);
  }
  if (input.lamports <= 0n || input.lamports > PRACTICE_MAX_LAMPORTS) {
    throw new ApiHttpError(
      "VALIDATION_FAILED",
      `Practice amount must be between 1 and ${PRACTICE_MAX_LAMPORTS} lamports (0.05 SOL).`,
      false,
    );
  }

  const profile = networkProfile(input.network);
  const rpc = createSolanaRpc(profile.rpcUrl);
  let latest;
  try {
    latest = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  } catch (err) {
    throw new ApiHttpError(
      "PROVIDER_UNAVAILABLE",
      `The ${profile.label} RPC could not provide a blockhash: ${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }

  const transaction = compilePracticeTransferTransaction({
    wallet: input.wallet,
    destination,
    lamports: input.lamports,
    lifetime: latest.value,
  });

  const record = await db.practiceTransaction.create({
    data: {
      userId: input.userId,
      network: profile.network,
      wallet: input.wallet,
      destination,
      lamports: input.lamports,
      blockhash: String(latest.value.blockhash),
      lastValidBlockHeight: BigInt(latest.value.lastValidBlockHeight),
    },
  });

  return {
    id: record.id,
    network: profile.network,
    wallet: input.wallet,
    destination,
    lamports: input.lamports.toString(),
    transaction,
    blockhash: String(latest.value.blockhash),
    lastValidBlockHeight: String(latest.value.lastValidBlockHeight),
    explorerBase: "https://explorer.solana.com/tx/",
  };
}

export interface PracticeTransferResult {
  id: string;
  network: SolanaNetwork;
  status: string;
  signature: string | null;
  explorerUrl: string | null;
  error: string | null;
}

export interface PracticeSubmitDeps {
  sendTransaction?: (rpcUrl: string, signedTransaction: string) => Promise<string>;
  confirm?: (rpcUrl: string, signature: string, lastValidBlockHeight?: bigint) => Promise<ConfirmationOutcome>;
}

export async function submitPracticeTransfer(
  input: {
    userId: string;
    id: string;
    signedTransaction: string;
  },
  deps?: PracticeSubmitDeps,
): Promise<PracticeTransferResult> {
  const record = await db.practiceTransaction.findFirst({ where: { id: input.id, userId: input.userId } });
  if (!record) throw new ApiHttpError("NOT_FOUND", "Practice transfer not found for this account.", false);
  if (record.status === "CONFIRMED" || record.status === "FAILED" || record.status === "EXPIRED") {
    return {
      id: record.id,
      network: record.network as SolanaNetwork,
      status: record.status,
      signature: record.signature,
      explorerUrl: record.signature ? explorerTxUrl(record.network as SolanaNetwork, record.signature) : null,
      error: record.error,
    };
  }
  if (typeof input.signedTransaction !== "string" || input.signedTransaction.length < 64 || input.signedTransaction.length > 20_000) {
    throw new ApiHttpError("VALIDATION_FAILED", "signedTransaction must be base64 wire bytes.", false);
  }
  assertPracticeNetwork(record.network);
  const decoded = decodeWireTransaction(input.signedTransaction);
  if (!decoded.signature) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction is missing a signature.", false);
  }
  assertPracticeTransferMatches(input.signedTransaction, record);

  const profile = networkProfile(record.network as SolanaNetwork);
  const confirm = deps?.confirm ?? ((url: string, sig: string, height?: bigint) => confirmSignature(url, sig, height));
  const send = deps?.sendTransaction ?? sendRawSolanaTransaction;
  const resultFor = (status: string, signature: string | null, error: string | null): PracticeTransferResult => ({
    id: record.id,
    network: profile.network,
    status,
    signature,
    explorerUrl: signature ? explorerTxUrl(profile.network, signature) : null,
    error,
  });

  // Already broadcast once: never re-send the same bytes. Re-confirm.
  if (record.signature) {
    const outcome = await confirm(profile.rpcUrl, record.signature, record.lastValidBlockHeight);
    await db.practiceTransaction.updateMany({
      where: { id: record.id, signature: record.signature },
      data: { status: outcome.status, error: outcome.error },
    });
    return resultFor(outcome.status, record.signature, outcome.error);
  }

  const signature = decoded.signature;
  const claim = await db.practiceTransaction.updateMany({
    where: {
      id: record.id,
      userId: input.userId,
      status: { notIn: ["CONFIRMED", "FAILED", "EXPIRED"] },
      signature: null,
    },
    data: { status: "SUBMITTED", signature },
  });
  if (claim.count !== 1) {
    const latest = await db.practiceTransaction.findUnique({ where: { id: record.id } });
    if (!latest) throw new ApiHttpError("NOT_FOUND", "Practice transfer not found for this account.", false);
    if (latest.signature) {
      const outcome = await confirm(profile.rpcUrl, latest.signature, latest.lastValidBlockHeight);
      await db.practiceTransaction.updateMany({
        where: { id: latest.id, signature: latest.signature },
        data: { status: outcome.status, error: outcome.error },
      });
      return resultFor(outcome.status, latest.signature, outcome.error);
    }
    return resultFor(latest.status, latest.signature, latest.error);
  }

  try {
    await send(profile.rpcUrl, input.signedTransaction);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isAmbiguousSolanaSendError(message)) {
      await db.practiceTransaction.updateMany({
        where: { id: record.id, signature, status: "SUBMITTED" },
        data: { status: "SUBMITTED", error: message },
      });
      throw new ApiHttpError(
        "PROVIDER_UNAVAILABLE",
        `The ${profile.label} RPC outcome is uncertain: ${message}. Retry to check confirmation.`,
        true,
      );
    }
    await db.practiceTransaction.updateMany({
      where: { id: record.id, signature },
      data: { status: "FAILED", error: message },
    });
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", `The ${profile.label} RPC rejected the transfer: ${message}`, true);
  }

  const outcome = await confirm(profile.rpcUrl, signature, record.lastValidBlockHeight);
  await db.practiceTransaction.updateMany({
    where: { id: record.id, signature },
    data: { status: outcome.status, error: outcome.error },
  });
  return resultFor(outcome.status, signature, outcome.error);
}

export interface PracticeTransferRow {
  id: string;
  network: string;
  wallet: string;
  destination: string;
  lamports: string;
  status: string;
  signature: string | null;
  createdAt: string;
  explorerUrl: string | null;
  error: string | null;
}

export async function listPracticeTransfers(userId: string, limit = 20): Promise<PracticeTransferRow[]> {
  const rows = await db.practiceTransaction.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(limit, 1), 50),
  });
  return rows.map((row) => ({
    id: row.id,
    network: row.network,
    wallet: row.wallet,
    destination: row.destination,
    lamports: row.lamports.toString(),
    status: row.status,
    signature: row.signature,
    createdAt: row.createdAt.toISOString(),
    explorerUrl: row.signature ? explorerTxUrl(row.network as SolanaNetwork, row.signature) : null,
    error: row.error,
  }));
}
