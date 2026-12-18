/**
 * One-time Solana Attestation Service setup for a cluster.
 *
 * Creates (idempotently) the FoundrySignal credential and the evidence schema
 * under it, signed by the platform attestation authority, then prints the
 * values to put in the environment:
 *
 *   SAS_CREDENTIAL=…
 *   SAS_SCHEMA=…
 *
 * Required environment:
 *   SOLANA_ATTESTATION_AUTHORITY_SECRET  base58 64-byte keypair (NEVER in the web env)
 * Optional:
 *   SOLANA_ATTESTATION_NETWORK           devnet (default) | mainnet-beta
 *   SOLANA_RPC_URL                      RPC endpoint (defaults to the network profile)
 *   SAS_CREDENTIAL_NAME                 default "FoundrySignal"
 *   SAS_SCHEMA_NAME                     default "FoundrySignal Evidence v1"
 *
 * Usage: bun scripts/setup-sas.ts
 */
import {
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
import { getAddressEncoder, getUtf8Encoder, getProgramDerivedAddress } from "@solana/kit";
import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/signers";
import { getBase58Encoder } from "@solana/kit";
import { SAS_PROGRAM_ID } from "@/lib/solana/attestation";
import { networkProfile, type SolanaNetwork } from "@/lib/solana/networks";
import { confirmSignature } from "@/lib/solana/confirm";
import sasIdl from "../idl/solana_attestation_service.json";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";

interface IdlArg { name: string; type: { kind: string; format?: string; prefix?: { format?: string }; type?: { kind?: string } } }
interface IdlIx {
  name: string;
  accounts: Array<{ name: string; isSigner?: boolean; isWritable?: boolean }>;
  arguments: Array<IdlArg & { defaultValue?: { kind?: string; bytes?: number[]; number?: number } }>;
}
// The committed IDL is Codama JSON; only the instruction list is needed here.
const idl = sasIdl as unknown as { program: { instructions: IdlIx[] } };
const instructions = idl.program.instructions;
const ACCOUNT_ROLE = {
  readonly: 0,
  writable: 1,
  readonlySigner: 2,
  writableSigner: 3,
} as const;

/**
 * Instruction accounts in IDL order. Roles are the IDL's, upgraded to the
 * maximum across duplicates: the same operator address can be payer (writable
 * signer) and authority (readonly signer), and the message compiler merges
 * duplicate metas with bitwise OR, so a weaker duplicate would clear the
 * fee-payer's writable flag and the node rejects the fee payment.
 */
function accountsFor(name: string, addresses: Record<string, string>) {
  const metas = ix(name).accounts.map((account) => {
    const addr = addresses[account.name];
    if (!addr) throw new Error(`No address for account ${account.name} of ${name}`);
    const role = account.isSigner
      ? account.isWritable ? ACCOUNT_ROLE.writableSigner : ACCOUNT_ROLE.readonlySigner
      : account.isWritable ? ACCOUNT_ROLE.writable : ACCOUNT_ROLE.readonly;
    return { addr, role };
  });
  const maxRole = new Map<string, number>();
  for (const { addr, role } of metas) maxRole.set(addr, Math.max(maxRole.get(addr) ?? 0, role));
  return metas.map(({ addr }) => ({ address: address(addr), role: maxRole.get(addr) ?? 0 }));
}

function ix(name: string): IdlIx {
  const found = instructions.find((i) => i.name === name);
  if (!found) throw new Error(`IDL has no ${name}`);
  return found;
}
// SAS discriminates on a single u8 carried as the IDL's number default.
function discriminator(name: string): Uint8Array {
  const dv = ix(name).arguments[0].defaultValue;
  if (dv?.kind === "numberValueNode" && typeof dv.number === "number") return Uint8Array.from([dv.number]);
  if (dv?.kind === "bytesValueNode" && dv.bytes) return Uint8Array.from(dv.bytes);
  throw new Error(`no discriminator for ${name}`);
}

// ── Borsh argument helpers (Codama types) ──────────────────────────────
function u32(value: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, value, true);
  return b;
}
function borshString(value: string): Uint8Array {
  const s = getUtf8Encoder().encode(value);
  return Uint8Array.from([...u32(s.length), ...s]);
}
function vecBytes(items: number[]): Uint8Array {
  return Uint8Array.from([...u32(items.length), ...items]);
}
// fieldNames is a prefixed array: u32 count, then each u32-prefixed string.
function vecStrings(items: string[]): Uint8Array {
  return Uint8Array.from([...u32(items.length), ...items.flatMap((s) => [...borshString(s)])]);
}
function concat(...parts: Uint8Array[]): Uint8Array {
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}

type Seed = Parameters<typeof getProgramDerivedAddress>[0]["seeds"][number];
async function pda(seeds: Seed[]): Promise<string> {
  const [p] = await getProgramDerivedAddress({ programAddress: address(SAS_PROGRAM_ID), seeds });
  return String(p);
}
const addrEnc = (a: string) => getAddressEncoder().encode(address(a));

async function send(
  rpc: ReturnType<typeof createSolanaRpc>,
  signer: KeyPairSigner,
  instruction: { programAddress: ReturnType<typeof address>; accounts: Array<{ address: ReturnType<typeof address>; role: number }>; data: Uint8Array },
  label: string,
) {
  // Fetch the blockhash from the SAME client that will send the transaction,
  // immediately before sending. The public RPC is load-balanced across nodes:
  // a blockhash obtained from one node can be unknown to the node that runs
  // preflight, which surfaces as BlockhashNotFound ("invalid instruction data").
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(signer.address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstruction(instruction as Parameters<typeof appendTransactionMessageInstruction>[0], m),
  );
  const tx = compileTransaction(message);
  // The signer requires the nominal "within size limit" brand; the transaction
  // here is a single small instruction, so the assertion is a formality. The
  // cast is confined to this operator script.
  const [signatures] = await signer.signTransactions([tx as Parameters<KeyPairSigner["signTransactions"]>[0][number]]);
  // The signer's map holds only this signer; the fee-payer slot must carry its
  // signature, so merge over the transaction's (empty) map in slot order.
  const signed = { ...tx, signatures: { ...tx.signatures, ...signatures } };
  const wire = getBase64EncodedWireTransaction(signed as Parameters<typeof getBase64EncodedWireTransaction>[0]);
  const simOpts = { encoding: "base64", sigVerify: true } as const;
  const simulated = await rpc.simulateTransaction(wire, simOpts).send();
  console.error(`[${label}] blockhash used: ${String(lifetime.blockhash)}`);
  console.error(`[${label}] blockhash valid: ${(await rpc.isBlockhashValid(lifetime.blockhash, { commitment: "confirmed" }).send()).value}`);
  console.error(`[${label}] sim verify=${JSON.stringify({ sigVerify: true, encoding: "base64" })} err=${String(simulated.value.err)}`);
  if (simulated.value.err) {
    console.error(`[${label}] data:`, Buffer.from(instruction.data).toString("hex"));
    console.error(`[${label}] accounts:`, instruction.accounts.map((a) => `${a.address}:${a.role}`).join(" "));
    throw new Error(`[${label}] simulation failed: ${String(simulated.value.err)} ${simulated.value.logs?.slice(-4).join(" | ") ?? ""}`);
  }
  const signature = await rpc
    .sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 0n })
    .send();
  const outcome = await confirmSignature(profileRpc, String(signature), lifetime.lastValidBlockHeight);
  console.log(`${label}: ${outcome.status} ${signature}`);
  if (outcome.status !== "CONFIRMED") throw new Error(`${label} did not confirm: ${outcome.error}`);
}

const network = ((process.env.SOLANA_ATTESTATION_NETWORK ?? "devnet").trim() as SolanaNetwork);
const profile = networkProfile(network);
// Use the attestation NETWORK's endpoint, never a generic SOLANA_RPC_URL
// (which points at mainnet in a dev checkout): the authority's funds live on
// the cluster the credential is created on.
const profileRpc = profile.rpcUrl;
const secret = process.env.SOLANA_ATTESTATION_AUTHORITY_SECRET?.trim();
if (!secret) {
  console.error("Set SOLANA_ATTESTATION_AUTHORITY_SECRET (base58 64-byte keypair) first. It must never live in the web env.");
  process.exit(1);
}
const rpc = createSolanaRpc(profileRpc);
const authority = await createKeyPairSignerFromBytes(getBase58Encoder().encode(secret));

const credentialName = process.env.SAS_CREDENTIAL_NAME?.trim() || "FoundrySignal";
const schemaName = process.env.SAS_SCHEMA_NAME?.trim() || "FoundrySignal Evidence v1";
const credential = await pda([getUtf8Encoder().encode("credential"), addrEnc(String(authority.address)), getUtf8Encoder().encode(credentialName)]);
const schema = await pda([getUtf8Encoder().encode("schema"), addrEnc(credential), getUtf8Encoder().encode(schemaName), Uint8Array.from([1])]);

const credentialInfo = await rpc.getAccountInfo(address(credential), { encoding: "base64" }).send();
if (!credentialInfo.value) {
  const createIx = ix("createCredential");
  await send(rpc, authority, {
    programAddress: address(SAS_PROGRAM_ID),
    accounts: accountsFor("createCredential", {
      payer: String(authority.address),
      credential,
      authority: String(authority.address),
      systemProgram: SYSTEM_PROGRAM,
    }),
    data: concat(discriminator("createCredential"), borshString(credentialName), Uint8Array.from([...u32(0)])),
  }, "credential");
  void createIx;
} else {
  console.log(`credential exists: ${credential}`);
}

const schemaInfo = await rpc.getAccountInfo(address(schema), { encoding: "base64" }).send();
if (!schemaInfo.value) {
  // Layout: digest (string), kind (u8), uriHash (string) per SchemaDataTypes
  // (12 = String, 0 = U8; program/src/state/schema.rs).
  const layout = [12, 0, 12];
  await send(rpc, authority, {
    programAddress: address(SAS_PROGRAM_ID),
    accounts: accountsFor("createSchema", {
      payer: String(authority.address),
      authority: String(authority.address),
      credential,
      schema,
      systemProgram: SYSTEM_PROGRAM,
    }),
    data: concat(
      discriminator("createSchema"),
      borshString(schemaName),
      borshString("FoundrySignal evidence attestation: digest (32-byte hex), kind (u8), uriHash (32-byte hex)."),
      vecBytes(layout),
      vecStrings(["digest", "kind", "uriHash"]),
    ),
  }, "schema");
} else {
  console.log(`schema exists: ${schema}`);
}

console.log(`\nAdd to the web environment:\nSAS_CREDENTIAL=${credential}\nSAS_SCHEMA=${schema}\nSOLANA_ATTESTATION_NETWORK=${network}`);
