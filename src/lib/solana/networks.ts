/**
 * Solana network profiles.
 *
 * Production traffic stays on mainnet. Devnet and testnet exist for practice
 * transactions only: no billing, no production data, no real funds. Each
 * cluster has its own RPC configuration so a devnet key can never silently
 * become the mainnet key.
 */

import { createSolanaRpc } from "@solana/kit";

export const SOLANA_NETWORKS = ["mainnet-beta", "devnet", "testnet"] as const;
export type SolanaNetwork = (typeof SOLANA_NETWORKS)[number];

export const SOLANA_GENESIS_HASHES: Record<SolanaNetwork, string> = {
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
};

const PUBLIC_RPC: Record<SolanaNetwork, string> = {
  "mainnet-beta": "https://api.mainnet-beta.solana.com",
  devnet: "https://api.devnet.solana.com",
  testnet: "https://api.testnet.solana.com",
};


const RPC_ENV: Record<SolanaNetwork, string[]> = {
  "mainnet-beta": ["SOLANA_RPC_URL", "SOLANA_MAINNET_RPC_URL"],
  devnet: ["SOLANA_DEVNET_RPC_URL"],
  testnet: ["SOLANA_TESTNET_RPC_URL"],
};

const FALLBACK_ENV: Record<SolanaNetwork, string[]> = {
  "mainnet-beta": ["SOLANA_RPC_FALLBACK_URL"],
  devnet: ["SOLANA_DEVNET_RPC_FALLBACK_URL"],
  testnet: ["SOLANA_TESTNET_RPC_FALLBACK_URL"],
};

export interface NetworkProfile {
  network: SolanaNetwork;
  label: string;
  isProduction: boolean;
  genesisHash: string;
  rpcUrl: string;
  rpcHost: string;
  fallbackUrl: string | null;
  fallbackHost: string | null;
  practiceEnabled: boolean;
}

function firstEnv(names: readonly string[]): string {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return "";
}

export function endpointHostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
}

/** Practice is opt-in per network and never includes mainnet. */
export function practiceNetworks(): SolanaNetwork[] {
  if (process.env.SOLANA_PRACTICE_ENABLED === "false") return [];
  const raw = process.env.SOLANA_PRACTICE_NETWORKS?.trim() || "devnet,testnet";
  const requested = raw.split(",").map((value) => value.trim().toLowerCase());
  const allowed: SolanaNetwork[] = [];
  for (const network of requested) {
    if (network === "devnet" || network === "testnet") allowed.push(network);
  }
  return allowed;
}

export function isPracticeNetwork(network: string): network is "devnet" | "testnet" {
  return network === "devnet" || network === "testnet";
}

export function networkProfile(network: SolanaNetwork): NetworkProfile {
  const rpcUrl = firstEnv(RPC_ENV[network]) || PUBLIC_RPC[network];
  const fallbackUrl = firstEnv(FALLBACK_ENV[network]) || null;
  return {
    network,
    label: network === "mainnet-beta" ? "Mainnet" : network === "devnet" ? "Devnet" : "Testnet",
    isProduction: network === "mainnet-beta",
    genesisHash: SOLANA_GENESIS_HASHES[network],
    rpcUrl,
    rpcHost: endpointHostOf(rpcUrl),
    fallbackUrl,
    fallbackHost: fallbackUrl ? endpointHostOf(fallbackUrl) : null,
    practiceEnabled: network !== "mainnet-beta" && practiceNetworks().includes(network),
  };
}

export function explorerTxUrl(network: SolanaNetwork, signature: string): string {
  const cluster = network === "mainnet-beta" ? "" : `?cluster=${network}`;
  return `https://explorer.solana.com/tx/${signature}${cluster}`;
}

export function allNetworkProfiles(): NetworkProfile[] {
  return SOLANA_NETWORKS.map(networkProfile);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  const { promise: timed, resolve, reject } = Promise.withResolvers<T>();
  const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  promise.then(
    (value) => {
      clearTimeout(timer);
      resolve(value);
    },
    (err) => {
      clearTimeout(timer);
      reject(err);
    },
  );
  return timed;
}

export interface NetworkProbe {
  network: SolanaNetwork;
  host: string;
  reachable: boolean;
  clusterOk: boolean;
  latencyMs: number;
  slot: string | null;
  version: string | null;
  error: string | null;
}

/** Read-only probe used by the network status API and practice UI. */
export async function probeNetwork(network: SolanaNetwork, timeoutMs = 8_000): Promise<NetworkProbe> {
  const profile = networkProfile(network);
  const started = Date.now();
  try {
    const rpc = createSolanaRpc(profile.rpcUrl);
    const [health, genesisHash, slot, version] = await withTimeout(
      Promise.all([
        rpc.getHealth().send(),
        rpc.getGenesisHash().send(),
        rpc.getSlot({ commitment: "confirmed" }).send(),
        rpc.getVersion().send(),
      ]),
      timeoutMs,
    );
    return {
      network,
      host: profile.rpcHost,
      reachable: health === "ok",
      clusterOk: genesisHash === profile.genesisHash,
      latencyMs: Date.now() - started,
      slot: String(slot),
      version: version["solana-core"] ?? null,
      error: null,
    };
  } catch (err) {
    return {
      network,
      host: profile.rpcHost,
      reachable: false,
      clusterOk: false,
      latencyMs: Date.now() - started,
      slot: null,
      version: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
