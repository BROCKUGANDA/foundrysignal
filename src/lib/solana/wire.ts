/**
 * Decodes a wallet-signed Solana wire transaction so the server can verify that
 * the bytes it is about to submit match the intent it prepared. Without this
 * check, a client could submit any signed transaction under a record whose
 * stored destination/amount/digest it never actually authorized.
 *
 * Read-only: decoding never signs and never contacts the network.
 */

import {
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
} from "@solana/kit";
import { ApiHttpError } from "@/lib/contracts/http";

export interface DecodedInstruction {
  program: string;
  accounts: string[];
  data: Uint8Array;
}

export interface DecodedWireTransaction {
  feePayer: string;
  signature: string | null;
  instructions: DecodedInstruction[];
  /** Lookup-table accounts cannot be resolved server-side, so callers reject. */
  hasAddressLookups: boolean;
}

export function decodeWireTransaction(base64: string): DecodedWireTransaction {
  let message;
  let signature: string | null = null;
  try {
    const bytes = getBase64Encoder().encode(base64);
    const transaction = getTransactionDecoder().decode(bytes);
    try {
      signature = getSignatureFromTransaction(transaction);
    } catch {
      signature = null;
    }
    message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
  } catch {
    throw new ApiHttpError("VALIDATION_FAILED", "signedTransaction is not a valid Solana wire transaction.", false);
  }

  const accounts = message.staticAccounts;
  if (accounts.length === 0) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction has no accounts.", false);
  }
  const instructions = message.instructions.map((instruction) => ({
    program: String(accounts[instruction.programAddressIndex]),
    accounts: (instruction.accountIndices ?? []).map((index) => String(accounts[index])),
    data: Uint8Array.from(instruction.data ?? []),
  }));
  const hasAddressLookups =
    "addressTableLookups" in message && (message.addressTableLookups?.length ?? 0) > 0;

  return { feePayer: String(accounts[0]), signature, instructions, hasAddressLookups };
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Rejects transactions the server cannot fully inspect. */
export function assertSingleInstruction(
  wire: DecodedWireTransaction,
  label: string,
): DecodedInstruction {
  if (wire.hasAddressLookups) {
    throw new ApiHttpError("VALIDATION_FAILED", `${label} must not use address lookup tables.`, false);
  }
  if (wire.instructions.length !== 1) {
    throw new ApiHttpError("VALIDATION_FAILED", `${label} must contain exactly one instruction.`, false);
  }
  return wire.instructions[0];
}
