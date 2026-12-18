import { address as solanaAddress } from "@solana/kit";
import { getAddress } from "viem";

export type ChainReference =
  | "solana:mainnet-beta"
  | "solana:devnet"
  | "eip155:1"
  | "eip155:11155111";
export type ChainNamespace = "solana" | "eip155";

export interface ChainConfig {
  reference: ChainReference;
  namespace: ChainNamespace;
  chainId: string;
  walletChain: string;
  label: string;
  environment: "production" | "test";
  rpcEnvironmentKey: string;
  explorerBaseUrl: string;
}

export const CHAIN_REGISTRY: Readonly<Record<ChainReference, Readonly<ChainConfig>>> = Object.freeze({
  "solana:mainnet-beta": {
    reference: "solana:mainnet-beta",
    namespace: "solana",
    chainId: "mainnet-beta",
    walletChain: "solana:mainnet",
    label: "Solana Mainnet Beta",
    environment: "production",
    rpcEnvironmentKey: "SOLANA_RPC_URL",
    explorerBaseUrl: "https://explorer.solana.com",
  },
  "solana:devnet": {
    reference: "solana:devnet",
    namespace: "solana",
    chainId: "devnet",
    walletChain: "solana:devnet",
    label: "Solana Devnet",
    environment: "test",
    rpcEnvironmentKey: "SOLANA_DEVNET_RPC_URL",
    explorerBaseUrl: "https://explorer.solana.com/?cluster=devnet",
  },
  "eip155:1": {
    reference: "eip155:1",
    namespace: "eip155",
    chainId: "1",
    walletChain: "0x1",
    label: "Ethereum Mainnet",
    environment: "production",
    rpcEnvironmentKey: "EVM_RPC_URL",
    explorerBaseUrl: "https://etherscan.io",
  },
  "eip155:11155111": {
    reference: "eip155:11155111",
    namespace: "eip155",
    chainId: "11155111",
    walletChain: "0xaa36a7",
    label: "Ethereum Sepolia",
    environment: "test",
    rpcEnvironmentKey: "EVM_SEPOLIA_RPC_URL",
    explorerBaseUrl: "https://sepolia.etherscan.io",
  },
});

export function getChainConfig(reference: string): ChainConfig | null {
  return Object.hasOwn(CHAIN_REGISTRY, reference) ? CHAIN_REGISTRY[reference as ChainReference] : null;
}

export function canonicalizeChainAddress(reference: string, address: string): string {
  const chain = getChainConfig(reference);
  if (!chain) throw new Error("Unsupported chain reference");
  if (chain.namespace === "solana") {
    try {
      return String(solanaAddress(address));
    } catch {
      throw new Error("Invalid Solana address");
    }
  }
  if (!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error("Invalid EVM address");
  const checksummed = getAddress(address);
  const body = address.slice(2);
  if (/[a-f]/.test(body) && /[A-F]/.test(body) && address !== checksummed) {
    throw new Error("Invalid EIP-55 address checksum");
  }
  return checksummed;
}

export function getEvmChainReference(chainId: string | number): Extract<ChainReference, `eip155:${string}`> | null {
  try {
    if (typeof chainId === "number" && (!Number.isSafeInteger(chainId) || chainId < 0)) return null;
    const raw = String(chainId);
    if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(raw)) return null;
    const reference = `eip155:${BigInt(raw).toString(10)}`;
    const chain = getChainConfig(reference);
    return chain?.namespace === "eip155" ? chain.reference as Extract<ChainReference, `eip155:${string}`> : null;
  } catch {
    return null;
  }
}

export function chainAssetKey(reference: string, address: string): string {
  const chain = getChainConfig(reference);
  if (!chain) throw new Error("Unsupported chain reference");
  return `${chain.namespace}:${chain.chainId}:${canonicalizeChainAddress(reference, address)}`;
}