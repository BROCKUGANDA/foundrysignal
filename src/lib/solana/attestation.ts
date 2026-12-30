/**
 * Solana Attestation Service (SAS) client.
 *
 * The official program (22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG, deployed
 * on devnet and mainnet) models Credentials (an authority + authorized signers)
 * → Schemas (field layout) → Attestations (PDA of credential, schema, nonce).
 * This module derives those PDAs and builds CreateAttestation by hand from the
 * committed IDL, so the web process needs no generated client.
 *
 * `SAS_CREDENTIAL` and `SAS_SCHEMA` must name a credential the platform's
 * authority controls and a schema published under it (create them once with
 * `bun scripts/setup-sas.ts`). Attestation data is the schema-conforming
 * payload: digest (32 bytes), kind (u8), uri hash (32 bytes).
 */

import { createHash } from "node:crypto";
import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getUtf8Encoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { isValidSolanaAddress } from "@/lib/providers/solana";
import { confirmSignature, isAmbiguousSolanaSendError, sendRawSolanaTransaction, type ConfirmationOutcome } from "./confirm";
import {
  SOLANA_NETWORKS,
  explorerTxUrl,
  networkProfile,
  type SolanaNetwork,
} from "./networks";
import { assertSingleInstruction, bytesEqual, decodeWireTransaction } from "./wire";
import sasIdlJson from "../../../idl/solana_attestation_service.json";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ZERO_HASH = `0x${"0".repeat(64)}`;

export function normalizeDigest(value: string, label = "digest"): string {
  const hex = value.trim().replace(/^0x/i, "");
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new ApiHttpError("VALIDATION_FAILED", `${label} must be a 32-byte hex string.`, false);
  }
  return `0x${hex.toLowerCase()}`;
}

function digestBytes(digest: string): Uint8Array {
  return Uint8Array.from(Buffer.from(digest.replace(/^0x/i, ""), "hex"));
}

export const ATTESTATION_KINDS = ["REPORT", "EVIDENCE", "SCORECARD", "OTHER"] as const;

/** Official SAS program id (same on devnet and mainnet; absent on testnet). */
export const SAS_PROGRAM_ID = "22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG";

function requireSasConfig(): { programId: string; credential: string; schema: string } {
  const config = attestationConfig();
  if (!config.configured || !config.programId || !config.credential || !config.schema) {
    throw new ApiHttpError(
      "CONFIGURATION_REQUIRED",
      `The attestation service is not configured. Set ${config.missingEnv.join(", ")}.`,
      false,
      { requiredEnv: config.missingEnv },
    );
  }
  return { programId: config.programId, credential: config.credential, schema: config.schema };
}

/** 90-day default validity: the IDL requires an expiry in the future. */
const ATTESTATION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface AttestationConfig {
  configured: boolean;
  network: SolanaNetwork;
  programId: string | null;
  credential: string | null;
  schema: string | null;
  rpcHost: string;
  missingEnv: string[];
}

export function attestationNetwork(): SolanaNetwork {
  const raw = (process.env.SOLANA_ATTESTATION_NETWORK ?? "devnet").trim().toLowerCase();
  const network = SOLANA_NETWORKS.find((candidate) => candidate === raw);
  if (!network) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "SOLANA_ATTESTATION_NETWORK must be mainnet-beta, devnet or testnet.", false);
  }
  return network;
}

export function attestationConfig(): AttestationConfig {
  const network = attestationNetwork();
  const programId = process.env.SAS_PROGRAM_ID?.trim() || SAS_PROGRAM_ID;
  const credential = process.env.SAS_CREDENTIAL?.trim() || null;
  const schema = process.env.SAS_SCHEMA?.trim() || null;
  const missingEnv: string[] = [];
  if (!isValidSolanaAddress(programId)) missingEnv.push("SAS_PROGRAM_ID (invalid address)");
  if (!credential) missingEnv.push("SAS_CREDENTIAL");
  else if (!isValidSolanaAddress(credential)) missingEnv.push("SAS_CREDENTIAL (invalid address)");
  if (!schema) missingEnv.push("SAS_SCHEMA");
  else if (!isValidSolanaAddress(schema)) missingEnv.push("SAS_SCHEMA (invalid address)");
  if (network === "testnet") missingEnv.push("SOLANA_ATTESTATION_NETWORK (the SAS program is not deployed on testnet; use devnet)");
  return {
    configured: missingEnv.length === 0,
    network,
    programId: isValidSolanaAddress(programId) ? programId : null,
    credential: credential && isValidSolanaAddress(credential) ? credential : null,
    schema: schema && isValidSolanaAddress(schema) ? schema : null,
    rpcHost: networkProfile(network).rpcHost,
    missingEnv,
  };
}

/** Attestation payload: 32-byte digest, 1-byte kind, 32-byte uri hash. */
const ATTESTATION_DATA_LEN = 65;

interface SasInstruction {
  discriminator: Uint8Array;
  accounts: string[];
}

/**
 * Parses the committed SAS IDL (Codama program JSON). Each instruction carries
 * its 8-byte discriminator as the default of the first argument and its
 * account list in order; both are read from the file rather than hard-coded.
 */
export function parseSasIdl(idl: { program: { instructions: Array<{ name: string; accounts?: Array<{ name: string }>; arguments?: Array<{ name: string; defaultValue?: { kind?: string; bytes?: number[]; number?: number } }> }> } }): Record<string, SasInstruction> {
  const out: Record<string, SasInstruction> = {};
  for (const ix of idl.program.instructions) {
    const discArg = ix.arguments?.[0];
    const dv = discArg?.defaultValue;
    const bytes = dv?.kind === "bytesValueNode" ? dv.bytes : dv?.kind === "numberValueNode" && typeof dv.number === "number" ? [dv.number] : undefined;
    out[ix.name] = {
      discriminator: Uint8Array.from(bytes ?? []),
      accounts: (ix.accounts ?? []).map((a) => a.name),
    };
  }
  return out;
}

const SAS_IDL = parseSasIdl(sasIdlJson as unknown as Parameters<typeof parseSasIdl>[0]);

/**
 * SAS discriminates on a SINGLE u8 (program/src/entrypoint.rs: 0 create_credential,
 * 1 create_schema, 6 create_attestation, …), which the IDL carries as the
 * first argument's default. It is not an 8-byte Anchor tag.
 */
export function sasDiscriminator(name: string): Uint8Array {
  const entry = SAS_IDL[name];
  if (!entry || entry.discriminator.length !== 1) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", `The SAS IDL has no discriminator for ${name}.`, false);
  }
  return entry.discriminator;
}

export function sasAccounts(name: string): string[] {
  return SAS_IDL[name]?.accounts ?? [];
}

/**
 * CreateAttestation data: discriminator (u8), nonce (32), data (u32 LE length +
 * bytes), expiry (i64 LE) — the argument order of the committed IDL.
 */
export function encodeCreateAttestationData(nonce: Uint8Array, data: Uint8Array, expiry: bigint): Uint8Array {
  const out = new Uint8Array(1 + 32 + 4 + data.length + 8);
  out.set(sasDiscriminator("createAttestation"), 0);
  out.set(nonce, 1);
  new DataView(out.buffer).setUint32(33, data.length, true);
  out.set(data, 37);
  new DataView(out.buffer).setBigInt64(37 + data.length, expiry, true);
  return out;
}

/** Attestation data for an evidence record (schema-conforming payload). */
export function encodeAttestationPayload(digest: string, kind: number, uriHash: string): Uint8Array {
  const data = new Uint8Array(ATTESTATION_DATA_LEN);
  data.set(digestBytes(digest), 0);
  data.set([kind], 32);
  data.set(digestBytes(uriHash), 33);
  return data;
}

export function nonceBytes(nonce: string): Uint8Array {
  const bytes = Uint8Array.from(Buffer.from(nonce.replace(/^0x/i, ""), "hex"));
  if (bytes.length !== 32) {
    throw new ApiHttpError("VALIDATION_FAILED", "nonce must be a 32-byte hex string.", false);
  }
  return bytes;
}

/**
 * The signed bytes must be exactly the CreateAttestation instruction this
 * record describes: same fee payer, same SAS program, same attestation PDA,
 * same nonce and payload.
 */
export function assertAttestationMatches(
  signedTransaction: string,
  record: {
    wallet: string;
    programId: string | null;
    attestationAddress: string | null;
    nonce: string;
    digest: string;
    kind: number;
    uriHash: string;
    expiry: Date | null;
  },
): void {
  if (!record.programId || !record.attestationAddress) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "This attestation has no program or address.", false);
  }
  const wire = decodeWireTransaction(signedTransaction);
  if (wire.feePayer !== record.wallet) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction was not paid by the prepared wallet.", false);
  }
  const instruction = assertSingleInstruction(wire, "An attestation");
  if (instruction.program !== record.programId) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not invoke the attestation program.", false);
  }
  if (!instruction.accounts.includes(record.attestationAddress)) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not target the prepared attestation account.", false);
  }
  const expected = encodeCreateAttestationData(
    nonceBytes(record.nonce),
    encodeAttestationPayload(record.digest, record.kind, record.uriHash),
    BigInt(Math.floor((record.expiry ?? new Date(0)).getTime() / 1000)),
  );
  if (!bytesEqual(instruction.data, expected)) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not match the prepared nonce, payload and expiry.", false);
  }
}

/**
 * SAS PDA seeds (from the IDL/program constants):
 *   attestation: ["attestation", credential, schema, nonce]
 *   credential:  ["credential", authority, name]
 *   schema:      ["schema", credential, name, version_le_u16]
 */
export async function deriveAttestationAddress(
  programId: string,
  credential: string,
  schema: string,
  nonce: string,
): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId),
    seeds: [
      getUtf8Encoder().encode("attestation"),
      getAddressEncoder().encode(address(credential)),
      getAddressEncoder().encode(address(schema)),
      nonceBytes(nonce),
    ],
  });
  return String(pda);
}

export async function deriveCredentialAddress(programId: string, authority: string, name: string): Promise<string> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId),
    seeds: [
      getUtf8Encoder().encode("credential"),
      getAddressEncoder().encode(address(authority)),
      getUtf8Encoder().encode(name),
    ],
  });
  return String(pda);
}

export async function deriveSchemaAddress(
  programId: string,
  credential: string,
  name: string,
  version: number,
): Promise<string> {
  // The program derives with a ONE-byte version seed (`let version = &[1];`
  // in create_schema.rs), not the two-byte u16 the Codama IDL describes.
  if (version < 0 || version > 255) throw new ApiHttpError("VALIDATION_FAILED", "Schema version must fit in one byte.", false);
  const versionBytes = Uint8Array.from([version]);
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(programId),
    seeds: [
      getUtf8Encoder().encode("schema"),
      getAddressEncoder().encode(address(credential)),
      getUtf8Encoder().encode(name),
      versionBytes,
    ],
  });
  return String(pda);
}

export interface PreparedAttestation {
  id: string;
  network: SolanaNetwork;
  programId: string;
  credential: string;
  schema: string;
  nonce: string;
  wallet: string;
  digest: string;
  kind: number;
  uriHash: string;
  expiry: string;
  attestationAddress: string;
  transaction: string;
  blockhash: string;
  lastValidBlockHeight: string;
  explorerBase: string;
}

/**
 * Pure builder shared by preparation and tests. Account metas follow the
 * CreateAttestation IDL: payer (writable signer), authority (readonly signer),
 * credential, schema, attestation (writable), system program. The nonce is a
 * PDA-less data field, not an account.
 */
export function compileAttestationTransaction(input: {
  wallet: string;
  programId: string;
  credential: string;
  schema: string;
  attestationAddress: string;
  nonce: string;
  digest: string;
  kind: number;
  uriHash: string;
  expiry: bigint;
  lifetime: Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0];
}): string {
  const instruction = {
    programAddress: address(input.programId),
    accounts: [
      { address: address(input.wallet), role: AccountRole.WRITABLE_SIGNER },
      { address: address(input.wallet), role: AccountRole.READONLY_SIGNER },
      { address: address(input.credential), role: AccountRole.READONLY },
      { address: address(input.schema), role: AccountRole.READONLY },
      { address: address(input.attestationAddress), role: AccountRole.WRITABLE },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
    ],
    data: encodeCreateAttestationData(
      nonceBytes(input.nonce),
      encodeAttestationPayload(input.digest, input.kind, input.uriHash),
      input.expiry,
    ),
  };
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(input.wallet), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(input.lifetime, m),
    (m) => appendTransactionMessageInstruction(instruction, m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

export async function prepareAttestation(input: {
  userId: string;
  wallet: string;
  digest: string;
  kind: number;
  uriHash?: string;
}): Promise<PreparedAttestation> {
  if (!isValidSolanaAddress(input.wallet)) {
    throw new ApiHttpError("VALIDATION_FAILED", "A valid Solana wallet address is required.", false);
  }
  if (!Number.isInteger(input.kind) || input.kind < 0 || input.kind >= ATTESTATION_KINDS.length) {
    throw new ApiHttpError("VALIDATION_FAILED", `kind must be 0-${ATTESTATION_KINDS.length - 1}.`, false);
  }
  const digest = normalizeDigest(input.digest, "digest");
  const uriHash = normalizeDigest(input.uriHash ?? ZERO_HASH, "uriHash");
  const network = attestationNetwork();
  const { programId, credential, schema } = requireSasConfig();
  const profile = networkProfile(network);
  // One attestation per (credential, schema, payload): the nonce is derived
  // from the record itself, so an identical re-attestation lands on the same
  // PDA and fails as already-initialized rather than duplicating.
  const nonce = createHash("sha256").update(`${credential}:${schema}:${digest}:${input.kind}:${uriHash}`).digest("hex");
  const attestationAddress = await deriveAttestationAddress(programId, credential, schema, nonce);
  const expiry = new Date(Date.now() + ATTESTATION_TTL_MS);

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

  const transaction = compileAttestationTransaction({
    wallet: input.wallet,
    programId,
    credential,
    schema,
    attestationAddress,
    nonce,
    digest,
    kind: input.kind,
    uriHash,
    expiry: BigInt(Math.floor(expiry.getTime() / 1000)),
    lifetime: latest.value,
  });

  const record = await db.onchainAttestation.create({
    data: {
      userId: input.userId,
      chain: "SOLANA",
      network: profile.network,
      programId,
      wallet: input.wallet,
      digest,
      kind: input.kind,
      uriHash,
      attestationAddress,
      nonce,
      expiry,
      blockhash: String(latest.value.blockhash),
      lastValidBlockHeight: latest.value.lastValidBlockHeight,
    },
  });

  return {
    id: record.id,
    network: profile.network,
    programId,
    credential,
    schema,
    nonce,
    wallet: input.wallet,
    digest,
    kind: input.kind,
    uriHash,
    expiry: expiry.toISOString(),
    attestationAddress,
    transaction,
    blockhash: String(latest.value.blockhash),
    lastValidBlockHeight: String(latest.value.lastValidBlockHeight),
    explorerBase: "https://explorer.solana.com/tx/",
  };
}

export interface AttestationResult {
  id: string;
  status: string;
  signature: string | null;
  explorerUrl: string | null;
  error: string | null;
}

export interface AttestationSubmitDeps {
  sendTransaction?: (rpcUrl: string, signedTransaction: string) => Promise<string>;
  confirm?: (rpcUrl: string, signature: string, lastValidBlockHeight?: bigint) => Promise<ConfirmationOutcome>;
}

export async function submitAttestation(
  input: {
    userId: string;
    id: string;
    signedTransaction: string;
  },
  deps?: AttestationSubmitDeps,
): Promise<AttestationResult> {
  const record = await db.onchainAttestation.findFirst({
    where: { id: input.id, userId: input.userId, chain: "SOLANA" },
  });
  if (!record) throw new ApiHttpError("NOT_FOUND", "Attestation not found for this account.", false);
  if (record.status === "CONFIRMED" || record.status === "FAILED" || record.status === "EXPIRED") {
    return {
      id: record.id,
      status: record.status,
      signature: record.signature,
      explorerUrl: record.signature
        ? explorerTxUrl(record.network as SolanaNetwork, record.signature)
        : null,
      error: record.error,
    };
  }
  if (!record.nonce || !record.expiry) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "This attestation predates SAS binding; prepare a new one.", false);
  }
  const decoded = decodeWireTransaction(input.signedTransaction);
  if (!decoded.signature) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction is missing a signature.", false);
  }
  assertAttestationMatches(input.signedTransaction, { ...record, nonce: record.nonce });
  const profile = networkProfile(record.network as SolanaNetwork);
  const confirm = deps?.confirm ?? ((url: string, sig: string, height?: bigint) => confirmSignature(url, sig, height));
  const send = deps?.sendTransaction ?? sendRawSolanaTransaction;
  const resultFor = (status: string, signature: string | null, error: string | null): AttestationResult => ({
    id: record.id,
    status,
    signature,
    explorerUrl: signature ? explorerTxUrl(profile.network, signature) : null,
    error,
  });

  // Already broadcast once: re-confirm instead of re-sending the same bytes.
  if (record.signature) {
    const outcome = await confirm(profile.rpcUrl, record.signature, record.lastValidBlockHeight ?? undefined);
    await db.onchainAttestation.updateMany({
      where: { id: record.id, signature: record.signature },
      data: { status: outcome.status, error: outcome.error },
    });
    return resultFor(outcome.status, record.signature, outcome.error);
  }

  const signature = decoded.signature;
  const claim = await db.onchainAttestation.updateMany({
    where: {
      id: record.id,
      userId: input.userId,
      chain: "SOLANA",
      status: { notIn: ["CONFIRMED", "FAILED", "EXPIRED"] },
      signature: null,
    },
    data: { status: "SUBMITTED", signature },
  });
  if (claim.count !== 1) {
    const latest = await db.onchainAttestation.findUnique({ where: { id: record.id } });
    if (!latest) throw new ApiHttpError("NOT_FOUND", "Attestation not found for this account.", false);
    if (latest.signature) {
      const outcome = await confirm(profile.rpcUrl, latest.signature, latest.lastValidBlockHeight ?? undefined);
      await db.onchainAttestation.updateMany({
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
      await db.onchainAttestation.updateMany({
        where: { id: record.id, signature, status: "SUBMITTED" },
        data: { status: "SUBMITTED", error: message },
      });
      throw new ApiHttpError(
        "PROVIDER_UNAVAILABLE",
        `The ${profile.label} RPC outcome is uncertain: ${message}. Retry to check confirmation.`,
        true,
      );
    }
    await db.onchainAttestation.updateMany({
      where: { id: record.id, signature },
      data: { status: "FAILED", error: message },
    });
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", `The ${profile.label} RPC rejected the attestation: ${message}`, true);
  }

  const outcome = await confirm(profile.rpcUrl, signature, record.lastValidBlockHeight ?? undefined);
  await db.onchainAttestation.updateMany({
    where: { id: record.id, signature },
    data: { status: outcome.status, error: outcome.error },
  });
  return resultFor(outcome.status, signature, outcome.error);
}

const SAS_EVENT_AUTHORITY = "DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g";

/** CloseAttestation (SAS instruction 7): closes the attestation PDA and emits
 * a close event. Only the credential authority (the wallet that created the
 * attestation) may revoke it. */
export function encodeCloseAttestationData(): Uint8Array {
  return Uint8Array.from(sasDiscriminator("closeAttestation"));
}

export function compileCloseAttestationTransaction(input: {
  wallet: string;
  programId: string;
  credential: string;
  attestationAddress: string;
  lifetime: Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0];
}): string {
  const instruction = {
    programAddress: address(input.programId),
    accounts: [
      { address: address(input.wallet), role: AccountRole.WRITABLE_SIGNER },
      { address: address(input.wallet), role: AccountRole.READONLY_SIGNER },
      { address: address(input.credential), role: AccountRole.READONLY },
      { address: address(input.attestationAddress), role: AccountRole.WRITABLE },
      { address: address(SAS_EVENT_AUTHORITY), role: AccountRole.READONLY },
      { address: address(SYSTEM_PROGRAM), role: AccountRole.READONLY },
      { address: address(input.programId), role: AccountRole.READONLY },
    ],
    data: encodeCloseAttestationData(),
  };
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(input.wallet), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(input.lifetime, m),
    (m) => appendTransactionMessageInstruction(instruction, m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

export function assertCloseAttestationMatches(
  signedTransaction: string,
  record: {
    wallet: string;
    programId: string | null;
    attestationAddress: string | null;
    credential?: string | null;
  },
  credentialOverride?: string,
): void {
  if (!record.programId || !record.attestationAddress) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "This attestation has no program or address.", false);
  }
  const credential = record.credential ?? credentialOverride;
  if (!credential) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "The attestation credential is not configured.", false);
  }
  const wire = decodeWireTransaction(signedTransaction);
  if (wire.feePayer !== record.wallet) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction was not paid by the attestation wallet.", false);
  }
  const instruction = assertSingleInstruction(wire, "An attestation revocation");
  if (instruction.program !== record.programId) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not invoke the attestation program.", false);
  }
  const expected = [
    record.wallet,
    record.wallet,
    credential,
    record.attestationAddress,
    SAS_EVENT_AUTHORITY,
    SYSTEM_PROGRAM,
    record.programId,
  ];
  if (
    instruction.accounts.length !== expected.length ||
    instruction.accounts.some((account, index) => account !== expected[index])
  ) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not close the prepared attestation account.", false);
  }
  if (!bytesEqual(instruction.data, encodeCloseAttestationData())) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction is not a closeAttestation instruction.", false);
  }
}

export interface PreparedAttestationRevocation {
  id: string;
  network: SolanaNetwork;
  transaction: string;
  blockhash: string;
  lastValidBlockHeight: string;
  attestationAddress: string;
  wallet: string;
  credential: string;
  explorerBase: string;
}

export async function prepareAttestationRevocation(input: {
  userId: string;
  id: string;
  wallet: string;
}): Promise<PreparedAttestationRevocation> {
  if (!isValidSolanaAddress(input.wallet)) {
    throw new ApiHttpError("VALIDATION_FAILED", "A valid Solana wallet address is required.", false);
  }
  const record = await db.onchainAttestation.findFirst({
    where: { id: input.id, userId: input.userId, chain: "SOLANA" },
  });
  if (!record) throw new ApiHttpError("NOT_FOUND", "Attestation not found for this account.", false);
  if (record.status !== "CONFIRMED") {
    throw new ApiHttpError("CONFLICT", `Only a confirmed attestation can be revoked (status ${record.status}).`, false);
  }
  if (record.revokedAt || record.revocationStatus === "CONFIRMED") {
    throw new ApiHttpError("CONFLICT", "This attestation has already been revoked.", false);
  }
  if (record.revocationStatus === "SUBMITTED" && record.revocationSignature) {
    throw new ApiHttpError("CONFLICT", "A revocation transaction is already submitted; retry confirmation instead.", false);
  }
  if (record.wallet !== input.wallet) {
    throw new ApiHttpError("FORBIDDEN", "Only the wallet that created the attestation can revoke it.", false);
  }
  if (!record.programId || !record.attestationAddress) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "This attestation has no onchain program or address.", false);
  }
  const config = attestationConfig();
  if (!config.configured || !config.credential) {
    throw new ApiHttpError(
      "CONFIGURATION_REQUIRED",
      `The attestation service is not configured. Set ${config.missingEnv.join(", ")}.`,
      false,
      { requiredEnv: config.missingEnv },
    );
  }
  const profile = networkProfile(record.network as SolanaNetwork);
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
  const transaction = compileCloseAttestationTransaction({
    wallet: record.wallet,
    programId: record.programId,
    credential: config.credential,
    attestationAddress: record.attestationAddress,
    lifetime: latest.value,
  });
  await db.onchainAttestation.updateMany({
    where: { id: record.id, userId: input.userId, status: "CONFIRMED", revocationStatus: { not: "SUBMITTED" } },
    data: {
      revocationStatus: "PREPARED",
      revocationBlockhash: String(latest.value.blockhash),
      revocationLastValidBlockHeight: latest.value.lastValidBlockHeight,
      revocationError: null,
    },
  });
  return {
    id: record.id,
    network: record.network as SolanaNetwork,
    transaction,
    blockhash: String(latest.value.blockhash),
    lastValidBlockHeight: String(latest.value.lastValidBlockHeight),
    attestationAddress: record.attestationAddress,
    wallet: record.wallet,
    credential: config.credential,
    explorerBase: "https://explorer.solana.com/tx/",
  };
}

export interface AttestationRevocationResult {
  id: string;
  status: string;
  signature: string | null;
  explorerUrl: string | null;
  error: string | null;
}

export async function submitAttestationRevocation(
  input: { userId: string; id: string; signedTransaction: string },
  deps?: AttestationSubmitDeps,
): Promise<AttestationRevocationResult> {
  const record = await db.onchainAttestation.findFirst({
    where: { id: input.id, userId: input.userId, chain: "SOLANA" },
  });
  if (!record) throw new ApiHttpError("NOT_FOUND", "Attestation not found for this account.", false);
  if (record.status === "REVOKED" || record.revocationStatus === "CONFIRMED" || record.revokedAt) {
    return {
      id: record.id,
      status: "CONFIRMED",
      signature: record.revocationSignature,
      explorerUrl: record.revocationSignature
        ? explorerTxUrl(record.network as SolanaNetwork, record.revocationSignature)
        : null,
      error: null,
    };
  }
  if (record.status !== "CONFIRMED") {
    throw new ApiHttpError("CONFLICT", `Only a confirmed attestation can be revoked (status ${record.status}).`, false);
  }
  const config = attestationConfig();
  if (!config.configured || !config.credential) {
    throw new ApiHttpError(
      "CONFIGURATION_REQUIRED",
      `The attestation service is not configured. Set ${config.missingEnv.join(", ")}.`,
      false,
      { requiredEnv: config.missingEnv },
    );
  }
  if (!record.programId || !record.attestationAddress) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "This attestation has no onchain program or address.", false);
  }
  const profile = networkProfile(record.network as SolanaNetwork);
  const confirm = deps?.confirm ?? ((url: string, sig: string, height?: bigint) => confirmSignature(url, sig, height));
  const send = deps?.sendTransaction ?? sendRawSolanaTransaction;
  const resultFor = (status: string, signature: string | null, error: string | null): AttestationRevocationResult => ({
    id: record.id,
    status,
    signature,
    explorerUrl: signature ? explorerTxUrl(profile.network, signature) : null,
    error,
  });

  if (record.revocationSignature) {
    const outcome = await confirm(
      profile.rpcUrl,
      record.revocationSignature,
      record.revocationLastValidBlockHeight ?? undefined,
    );
    await db.onchainAttestation.updateMany({
      where: { id: record.id, revocationSignature: record.revocationSignature },
      data: {
        revocationStatus: outcome.status,
        revocationError: outcome.error,
        ...(outcome.status === "CONFIRMED" ? { status: "REVOKED", revokedAt: new Date() } : {}),
      },
    });
    return resultFor(outcome.status, record.revocationSignature, outcome.error);
  }

  if (record.revocationStatus !== "PREPARED") {
    throw new ApiHttpError("CONFLICT", "Prepare a revocation transaction before submitting it.", false);
  }
  const decoded = decodeWireTransaction(input.signedTransaction);
  if (!decoded.signature) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed revocation transaction is missing a signature.", false);
  }
  assertCloseAttestationMatches(input.signedTransaction, record, config.credential);
  const signature = decoded.signature;
  const claim = await db.onchainAttestation.updateMany({
    where: {
      id: record.id,
      userId: input.userId,
      chain: "SOLANA",
      status: "CONFIRMED",
      revocationSignature: null,
      revocationStatus: "PREPARED",
    },
    data: { revocationStatus: "SUBMITTED", revocationSignature: signature, revocationError: null },
  });
  if (claim.count !== 1) {
    const latest = await db.onchainAttestation.findUnique({ where: { id: record.id } });
    if (!latest) throw new ApiHttpError("NOT_FOUND", "Attestation not found for this account.", false);
    if (latest.revocationSignature) {
      const outcome = await confirm(
        profile.rpcUrl,
        latest.revocationSignature,
        latest.revocationLastValidBlockHeight ?? undefined,
      );
      await db.onchainAttestation.updateMany({
        where: { id: latest.id, revocationSignature: latest.revocationSignature },
        data: {
          revocationStatus: outcome.status,
          revocationError: outcome.error,
          ...(outcome.status === "CONFIRMED" ? { status: "REVOKED", revokedAt: new Date() } : {}),
        },
      });
      return resultFor(outcome.status, latest.revocationSignature, outcome.error);
    }
    return resultFor(latest.revocationStatus ?? "CONFLICT", null, latest.revocationError);
  }

  try {
    await send(profile.rpcUrl, input.signedTransaction);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isAmbiguousSolanaSendError(message)) {
      await db.onchainAttestation.updateMany({
        where: { id: record.id, revocationSignature: signature },
        data: { revocationStatus: "SUBMITTED", revocationError: message },
      });
      throw new ApiHttpError(
        "PROVIDER_UNAVAILABLE",
        `The ${profile.label} RPC outcome is uncertain: ${message}. Retry to check confirmation.`,
        true,
      );
    }
    await db.onchainAttestation.updateMany({
      where: { id: record.id, revocationSignature: signature },
      data: { revocationStatus: "FAILED", revocationError: message },
    });
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", `The ${profile.label} RPC rejected the revocation: ${message}`, true);
  }

  const outcome = await confirm(
    profile.rpcUrl,
    signature,
    record.revocationLastValidBlockHeight ?? undefined,
  );
  await db.onchainAttestation.updateMany({
    where: { id: record.id, revocationSignature: signature },
    data: {
      revocationStatus: outcome.status,
      revocationError: outcome.error,
      ...(outcome.status === "CONFIRMED" ? { status: "REVOKED", revokedAt: new Date() } : {}),
    },
  });
  return resultFor(outcome.status, signature, outcome.error);
}

export interface AttestationRow {
  id: string;
  chain: string;
  network: string;
  programId: string | null;
  wallet: string;
  digest: string;
  kind: number;
  uriHash: string;
  attestationAddress: string | null;
  signature: string | null;
  status: string;
  error: string | null;
  revocationStatus: string | null;
  revocationSignature: string | null;
  revokedAt: string | null;
  createdAt: string;
  explorerUrl: string | null;
}

export async function listAttestations(userId: string, limit = 20): Promise<AttestationRow[]> {
  const rows = await db.onchainAttestation.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(limit, 1), 50),
  });
  return rows.map((row) => ({
    id: row.id,
    chain: row.chain,
    network: row.network,
    programId: row.programId,
    wallet: row.wallet,
    digest: row.digest,
    kind: row.kind,
    uriHash: row.uriHash,
    attestationAddress: row.attestationAddress,
    signature: row.signature,
    status: row.status,
    error: row.error,
    revocationStatus: row.revocationStatus,
    revocationSignature: row.revocationSignature,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    explorerUrl: row.signature
      ? explorerTxUrl(row.network as SolanaNetwork, row.signature)
      : null,
  }));
}
