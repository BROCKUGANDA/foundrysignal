import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { getChainConfig } from "@/lib/chains/registry";
import { EvmAdapter } from "@/lib/providers/evm";
import { ProviderError } from "@/lib/providers/framework";
import { SolanaAdapter } from "@/lib/providers/solana";
import { recomputeVerification } from "@/lib/domain/evidence/engine";
import { mainnet, sepolia } from "viem/chains";

interface CollectedChainAsset {
  kind: string;
  provider: string;
  sourceIdentifier: string;
  adapterVersion: string;
  payload: Record<string, unknown>;
  slot: bigint | null;
  blockNumber: bigint | null;
  blockHash: string | null;
  observedAt: Date;
  providerLimitations: string[];
}

function uniqueObservationKey(assetId: string, provider: string, height: string, kind: string): string {
  return createHash("sha256").update(`${assetId}|${provider}|${height}|${kind}`).digest("hex");
}

function hasPrismaCode(error: unknown, code: string): boolean {
  return !!error && typeof error === "object" && "code" in error && (error as { code?: string }).code === code;
}

async function collect(asset: {
  id: string;
  namespace: string;
  chainReference: string | null;
  canonicalAddress: string;
  identityStatus: string;
}): Promise<CollectedChainAsset> {
  if (asset.identityStatus !== "QUALIFIED" || !asset.chainReference) {
    throw new ProviderError("PERMANENT", "Unqualified legacy chain assets cannot be collected until a network is established.", false);
  }
  const chain = getChainConfig(asset.chainReference);
  if (!chain || chain.namespace !== asset.namespace) {
    throw new ProviderError("PERMANENT", "Chain asset network identity is invalid.", false);
  }

  if (chain.namespace === "eip155") {
    const adapter = new EvmAdapter({ chain: chain.chainId === "1" ? mainnet : sepolia });
    if (!adapter.isConfigured) throw new ProviderError("PERMANENT", `RPC for ${chain.reference} is not configured.`, false);
    const info = await adapter.getTokenInfo(asset.canonicalAddress);
    if (info.chainId !== Number(chain.chainId)) throw new ProviderError("PERMANENT", "EVM RPC returned data for a different chain.", false);
    return {
      kind: "ERC20_METADATA",
      provider: "EVM_RPC",
      sourceIdentifier: `${chain.reference}:${asset.canonicalAddress}`,
      adapterVersion: "fs-evm-erc20-v1",
      payload: { ...info, chainReference: chain.reference },
      slot: null,
      blockNumber: info.blockNumber ? BigInt(info.blockNumber) : null,
      blockHash: null,
      observedAt: info.observedAt ? new Date(info.observedAt) : new Date(),
      providerLimitations: info.limitations ?? ["ERC-20 interface reads do not verify venture association or contract safety."],
    };
  }

  const endpoint = process.env[chain.rpcEnvironmentKey]?.trim();
  if (chain.reference === "solana:devnet" && !endpoint) {
    throw new ProviderError("PERMANENT", "SOLANA_DEVNET_RPC_URL is not configured.", false);
  }
  const adapter = new SolanaAdapter(endpoint ? { endpoint } : undefined);
  const info = await adapter.getMintInfo(asset.canonicalAddress);
  return {
    kind: "SOLANA_MINT_METADATA",
    provider: "ONCHAIN_RPC",
    sourceIdentifier: `${chain.reference}:${asset.canonicalAddress}`,
    adapterVersion: "fs-solana-mint-v1",
    payload: { ...info, chainReference: chain.reference },
    slot: BigInt(info.slot),
    blockNumber: null,
    blockHash: null,
    observedAt: new Date(),
    providerLimitations: ["Mint metadata and authority reads do not establish venture ownership or token safety."],
  };
}

export async function collectChainAsset(chainAssetId: string): Promise<{ observationId: string; duplicate: boolean }> {
  const asset = await db.chainAsset.findUnique({ where: { id: chainAssetId } });
  if (!asset) throw new ProviderError("PERMANENT", "Chain asset does not exist.", false);
  const result = await collect(asset);
  const height = result.blockNumber?.toString() ?? result.slot?.toString() ?? "unknown-height";
  const observationKey = uniqueObservationKey(chainAssetId, result.provider, height, result.kind);
  const existing = await db.chainAssetObservation.findUnique({ where: { observationKey } });
  if (existing) return { observationId: existing.id, duplicate: true };

  const payloadJson = JSON.stringify({
    chainAssetId,
    chainReference: asset.chainReference,
    provider: result.provider,
    sourceIdentifier: result.sourceIdentifier,
    adapterVersion: result.adapterVersion,
    kind: result.kind,
    observedAt: result.observedAt.toISOString(),
    blockNumber: result.blockNumber?.toString() ?? null,
    slot: result.slot?.toString() ?? null,
    payload: result.payload,
    limitations: result.providerLimitations,
  });
  const contentHash = createHash("sha256").update(payloadJson).digest("hex");
  const collectedAt = new Date();

  try {
    const observation = await db.$transaction(async (tx) => {
      const evidence = await tx.evidenceSource.create({
        data: {
          entityType: "TOKEN",
          entityId: chainAssetId,
          provider: result.provider === "EVM_RPC" ? "ONCHAIN_RPC" : result.provider,
          sourceType: result.kind,
          title: `${asset.chainReference} observation for ${asset.canonicalAddress}`,
          contentHash,
          collectorVersion: result.adapterVersion,
          transformationVersion: "1",
          collectedAt,
          observationTime: result.observedAt,
          verification: "UNKNOWN",
          explanation: result.providerLimitations.join(" "),
        },
      });
      await tx.evidenceSnapshot.create({
        data: { sourceId: evidence.id, payload: payloadJson, contentHash, sizeBytes: Buffer.byteLength(payloadJson) },
      });
      return tx.chainAssetObservation.create({
        data: {
          observationKey,
          chainAssetId,
          evidenceSourceId: evidence.id,
          kind: result.kind,
          provider: result.provider,
          sourceIdentifier: result.sourceIdentifier,
          adapterVersion: result.adapterVersion,
          schemaVersion: "1",
          payloadJson,
          slot: result.slot,
          blockNumber: result.blockNumber,
          blockHash: result.blockHash,
          collectedAt,
          observedAt: result.observedAt,
          providerLimitations: JSON.stringify(result.providerLimitations),
        },
      });
    });
    await recomputeVerification("TOKEN", chainAssetId);
    return { observationId: observation.id, duplicate: false };
  } catch (error) {
    if (hasPrismaCode(error, "P2002")) {
      const duplicate = await db.chainAssetObservation.findUnique({ where: { observationKey } });
      if (duplicate) return { observationId: duplicate.id, duplicate: true };
    }
    throw error;
  }
}