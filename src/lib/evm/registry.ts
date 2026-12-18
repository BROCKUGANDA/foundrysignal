/**
 * EVM mirror of the evidence registry (Foundry contract).
 *
 * Optional: if the EVM env is absent the surface reports CONFIGURATION_REQUIRED.
 * The API builds an unsigned transaction for the caller's EVM wallet and
 * submits the signed raw transaction; it never holds a key.
 */

import {
  createPublicClient,
  encodeFunctionData,
  http,
  isAddress,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  type Hex,
} from "viem";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";
import { ATTESTATION_KINDS, normalizeDigest } from "@/lib/solana/attestation";

export const EVIDENCE_REGISTRY_ABI = [
  {
    type: "function",
    name: "attest",
    stateMutability: "nonpayable",
    inputs: [
      { name: "digest", type: "bytes32" },
      { name: "kind", type: "uint8" },
      { name: "uriHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "revoke",
    stateMutability: "nonpayable",
    inputs: [{ name: "digest", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "getAttestation",
    stateMutability: "view",
    inputs: [
      { name: "authority", type: "address" },
      { name: "digest", type: "bytes32" },
    ],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "authority", type: "address" },
          { name: "kind", type: "uint8" },
          { name: "uriHash", type: "bytes32" },
          { name: "createdAt", type: "uint64" },
          { name: "revoked", type: "bool" },
        ],
      },
    ],
  },
] as const;

const ZERO_HASH = `0x${"0".repeat(64)}` as const;

export interface EvmRegistryConfig {
  configured: boolean;
  chainId: number | null;
  contractAddress: string | null;
  rpcHost: string | null;
  missingEnv: string[];
}

function env(name: string): string {
  return process.env[name]?.trim() ?? "";
}

export function evmRegistryConfig(): EvmRegistryConfig {
  const rpcUrl = env("EVM_RPC_URL");
  const contract = env("EVM_EVIDENCE_REGISTRY_ADDRESS");
  const chainRaw = env("EVM_CHAIN_ID");
  const chainId = /^\d+$/.test(chainRaw) ? Number(chainRaw) : null;
  const missingEnv: string[] = [];
  if (!rpcUrl) missingEnv.push("EVM_RPC_URL");
  if (!contract) missingEnv.push("EVM_EVIDENCE_REGISTRY_ADDRESS");
  else if (!isAddress(contract)) missingEnv.push("EVM_EVIDENCE_REGISTRY_ADDRESS (invalid address)");
  if (chainId === null) missingEnv.push("EVM_CHAIN_ID");
  let rpcHost: string | null = null;
  if (rpcUrl) {
    try {
      rpcHost = new URL(rpcUrl).host;
    } catch {
      missingEnv.push("EVM_RPC_URL (invalid URL)");
    }
  }
  return {
    configured: missingEnv.length === 0,
    chainId,
    contractAddress: isAddress(contract) ? contract : null,
    rpcHost,
    missingEnv,
  };
}

function requireConfig(): { chainId: number; contract: `0x${string}`; rpcUrl: string } {
  const config = evmRegistryConfig();
  if (!config.configured || config.chainId === null || !config.contractAddress) {
    throw new ApiHttpError(
      "CONFIGURATION_REQUIRED",
      `The EVM registry is not configured. Set ${config.missingEnv.join(", ")}.`,
      false,
      { requiredEnv: config.missingEnv },
    );
  }
  return {
    chainId: config.chainId,
    contract: config.contractAddress as `0x${string}`,
    rpcUrl: env("EVM_RPC_URL"),
  };
}

export interface PreparedEvmAttestation {
  id: string;
  network: string;
  chainId: number;
  from: string;
  to: string;
  data: string;
  value: string;
  nonce: number;
  gas: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
}

export async function prepareEvmAttestation(input: {
  userId: string;
  wallet: string;
  digest: string;
  kind: number;
  uriHash?: string;
}): Promise<PreparedEvmAttestation> {
  if (!isAddress(input.wallet)) {
    throw new ApiHttpError("VALIDATION_FAILED", "A valid EVM address is required.", false);
  }
  if (!Number.isInteger(input.kind) || input.kind < 0 || input.kind >= ATTESTATION_KINDS.length) {
    throw new ApiHttpError("VALIDATION_FAILED", `kind must be 0-${ATTESTATION_KINDS.length - 1}.`, false);
  }
  const digest = normalizeDigest(input.digest, "digest") as `0x${string}`;
  const uriHash = normalizeDigest(input.uriHash ?? ZERO_HASH, "uriHash") as `0x${string}`;
  const { chainId, contract, rpcUrl } = requireConfig();

  const client = createPublicClient({ chain: { id: chainId, name: `eip155:${chainId}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } }, transport: http(rpcUrl) });
  let actualChainId: number;
  try {
    actualChainId = await client.getChainId();
  } catch (err) {
    throw new ApiHttpError(
      "PROVIDER_UNAVAILABLE",
      `EVM RPC unavailable: ${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }
  if (actualChainId !== chainId) {
    throw new ApiHttpError(
      "CONFIGURATION_REQUIRED",
      `EVM_CHAIN_ID is ${chainId} but the RPC serves ${actualChainId}.`,
      false,
    );
  }

  const data = encodeFunctionData({
    abi: EVIDENCE_REGISTRY_ABI,
    functionName: "attest",
    args: [digest, input.kind, uriHash],
  });

  const [nonce, gasEstimate, fees] = await Promise.all([
    client.getTransactionCount({ address: input.wallet as `0x${string}` }),
    client.estimateGas({
      account: input.wallet as `0x${string}`,
      to: contract,
      data,
    }).catch(() => 150_000n),
    client.estimateFeesPerGas().catch(() => ({
      maxFeePerGas: 30_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
    })),
  ]);

  const network = `eip155:${chainId}`;
  const record = await db.onchainAttestation.create({
    data: {
      userId: input.userId,
      chain: "EVM",
      network,
      programId: contract,
      wallet: input.wallet,
      digest,
      kind: input.kind,
      uriHash,
    },
  });

  return {
    id: record.id,
    network,
    chainId,
    from: input.wallet,
    to: contract,
    data,
    value: "0x0",
    nonce,
    gas: (gasEstimate * 12n / 10n).toString(),
    maxFeePerGas: fees.maxFeePerGas.toString(),
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas.toString(),
  };
}

/**
 * The raw signed transaction must be the `attest` call this record describes:
 * same sender, same registry contract, same calldata, no value, same chain.
 */
export async function assertEvmAttestationMatches(
  signedTransaction: string,
  record: { wallet: string; programId: string | null; digest: string; kind: number; uriHash: string },
  chainId: number,
): Promise<void> {
  if (!record.programId) {
    throw new ApiHttpError("CONFIGURATION_REQUIRED", "This attestation has no registry contract.", false);
  }
  let parsed;
  try {
    parsed = parseTransaction(signedTransaction as Hex);
  } catch {
    throw new ApiHttpError("VALIDATION_FAILED", "signedTransaction is not a valid EVM transaction.", false);
  }
  if (parsed.to?.toLowerCase() !== record.programId.toLowerCase()) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not target the evidence registry.", false);
  }
  const expected = encodeFunctionData({
    abi: EVIDENCE_REGISTRY_ABI,
    functionName: "attest",
    args: [record.digest as Hex, record.kind, record.uriHash as Hex],
  });
  if ((parsed.data ?? "").toLowerCase() !== expected.toLowerCase()) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction does not match the prepared digest, kind and uri hash.", false);
  }
  if (parsed.value !== undefined && parsed.value > 0n) {
    throw new ApiHttpError("VALIDATION_FAILED", "An attestation must not transfer value.", false);
  }
  // Strict: a legacy (pre-EIP-155) transaction carries no chain id and could be
  // replayed on another chain, so it is rejected rather than accepted.
  if (parsed.chainId !== chainId) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction targets a different chain (or is a legacy replayable transaction).", false);
  }
  const from = await recoverTransactionAddress({
    serializedTransaction: signedTransaction as Parameters<typeof recoverTransactionAddress>[0]["serializedTransaction"],
  }).catch(() => null);
  if (!from || from.toLowerCase() !== record.wallet.toLowerCase()) {
    throw new ApiHttpError("VALIDATION_FAILED", "The signed transaction was not sent by the prepared wallet.", false);
  }
}

export interface EvmAttestationResult {
  id: string;
  status: string;
  transactionHash: string | null;
  explorerUrl: string | null;
  error: string | null;
}

export async function submitEvmAttestation(input: {
  userId: string;
  id: string;
  signedTransaction: string;
}): Promise<EvmAttestationResult> {
  const record = await db.onchainAttestation.findFirst({
    where: { id: input.id, userId: input.userId, chain: "EVM" },
  });
  if (!record) throw new ApiHttpError("NOT_FOUND", "EVM attestation not found for this account.", false);
  if (!/^0x[0-9a-fA-F]+$/.test(input.signedTransaction)) {
    throw new ApiHttpError("VALIDATION_FAILED", "signedTransaction must be 0x-prefixed hex.", false);
  }
  const { rpcUrl, chainId } = requireConfig();
  await assertEvmAttestationMatches(input.signedTransaction, record, chainId);
  const client = createPublicClient({ chain: { id: chainId, name: `eip155:${chainId}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } }, transport: http(rpcUrl) });

  // Already broadcast once: re-check the receipt instead of re-sending.
  if (record.signature) {
    let status = "SUBMITTED";
    let error: string | null = null;
    try {
      const receipt = await client.waitForTransactionReceipt({
        hash: record.signature as Hex,
        confirmations: 1,
        timeout: 60_000,
      });
      status = receipt.status === "success" ? "CONFIRMED" : "FAILED";
      if (receipt.status !== "success") error = "Transaction reverted.";
    } catch (err) {
      // The transaction was already broadcast: a receipt timeout is not a
      // failure. Keep it UNCERTAIN so a later call re-checks the same hash.
      status = "UNCERTAIN";
      error = err instanceof Error ? err.message : String(err);
    }
    await db.onchainAttestation.update({ where: { id: record.id }, data: { status, error } });
    return {
      id: record.id,
      status,
      transactionHash: record.signature,
      explorerUrl: null,
      error,
    };
  }

  // The transaction hash is deterministic from the signed bytes: compute and
  // persist it BEFORE broadcasting, so a dropped connection after the node
  // accepted the tx cannot lead to a re-broadcast of a different attempt.
  const hash = keccak256(input.signedTransaction as Hex);
  await db.onchainAttestation.update({
    where: { id: record.id },
    data: { status: "SUBMITTED", signature: hash },
  });
  try {
    await client.sendRawTransaction({ serializedTransaction: input.signedTransaction as Hex });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // "Already known" means the earlier broadcast did land; keep SUBMITTED so
    // the next call resolves it by receipt instead of re-sending.
    if (/already known|already imported|known transaction/i.test(message)) {
      throw new ApiHttpError("CONFLICT", "Transaction was already broadcast; re-submit to check its receipt.", true);
    }
    await db.onchainAttestation.update({
      where: { id: record.id },
      data: { status: "FAILED", error: message },
    });
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", `EVM RPC rejected the transaction: ${message}`, true);
  }

  let status = "SUBMITTED";
  let error: string | null = null;
  try {
    const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 1, timeout: 60_000 });
    status = receipt.status === "success" ? "CONFIRMED" : "FAILED";
    if (receipt.status !== "success") error = "Transaction reverted.";
  } catch (err) {
    // Broadcast succeeded; a missing receipt is unknown, not failed.
    status = "UNCERTAIN";
    error = err instanceof Error ? err.message : String(err);
  }

  await db.onchainAttestation.update({
    where: { id: record.id },
    data: { status, error },
  });

  return {
    id: record.id,
    status,
    transactionHash: hash,
    explorerUrl: null,
    error,
  };
}
