/**
 * Solana mainnet readiness — a read-only assessment, never a deployment.
 *
 * Covers the things that actually break a devnet-to-mainnet move:
 *  - cluster identity (genesis hash, not a URL that merely says "mainnet"),
 *  - a production RPC instead of the public rate-limited endpoint,
 *  - a reachable fallback endpoint,
 *  - PAYOUT_WALLET validity, onchain existence and a USDC token account,
 *  - the canonical USDC mint (a devnet/test mint would silently break billing),
 *  - priority-fee conditions and blockhash availability,
 *  - rent-exempt balance for a token account,
 *  - absence of signing keys from the application environment.
 *
 * The evaluator is pure so the checklist can be tested without a network.
 * `collectMainnetReadiness` performs the RPC reads and never throws: a failed
 * probe is reported as a failed check, which is the useful answer.
 */

import { address, createSolanaRpc } from "@solana/kit";
import { isValidSolanaAddress } from "@/lib/providers/solana";
import { practiceNetworks, probeNetwork, type NetworkProbe, type SolanaNetwork } from "./networks";

export const SOLANA_MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const SOLANA_DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const SOLANA_TESTNET_GENESIS_HASH = "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY";
export const CANONICAL_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const TOKEN_PROGRAMS = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
] as const;

const PUBLIC_RPC_HOSTS: Record<string, true> = {
  "api.mainnet-beta.solana.com": true,
  "api.mainnet.solana.com": true,
};
const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

export type SolanaCluster = "mainnet-beta" | "devnet" | "testnet" | "localnet" | "unknown";

const GENESIS_CLUSTERS: Record<string, SolanaCluster> = {
  [SOLANA_MAINNET_GENESIS_HASH]: "mainnet-beta",
  [SOLANA_DEVNET_GENESIS_HASH]: "devnet",
  [SOLANA_TESTNET_GENESIS_HASH]: "testnet",
};

export type CheckStatus = "PASS" | "WARN" | "FAIL";

export interface ReadinessCheck {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  remediation?: string;
}

export interface EndpointProbe {
  /** Host only — never the full URL, which may carry an API key. */
  host: string;
  cluster: SolanaCluster;
  healthy: boolean;
  latencyMs: number;
  genesisHash: string | null;
  slot: string | null;
  blockHeight: string | null;
  version: string | null;
  error: string | null;
}

export interface PayoutAssessment {
  address: string;
  exists: boolean;
  lamports: string | null;
  owner: string | null;
  executable: boolean;
  usdcAccounts: Array<{ address: string; amount: string; decimals: number }>;
  usdcError: string | null;
  error: string | null;
}

export interface FeeSummary {
  samples: number;
  p50: number;
  p75: number;
  p90: number;
  max: number;
  unit: "micro-lamports";
}

export interface BlockhashSummary {
  blockhash: string;
  lastValidBlockHeight: string;
  fetchedAt: string;
}

export interface ReadinessConfig {
  environment: string;
  clusterEnv: string;
  primaryHost: string;
  primaryIsPublic: boolean;
  fallbackConfigured: boolean;
  fallbackHost: string | null;
  usdcMint: string;
  payoutWallet: string | null;
  priorityFeeCap: number | null;
  signingKeyInEnv: string[];
}

export interface ReadinessInput {
  config: ReadinessConfig;
  primary: EndpointProbe | null;
  fallback: EndpointProbe | null;
  payout: PayoutAssessment | null;
  fees: FeeSummary | null;
  blockhash: BlockhashSummary | null;
  rentExemptLamports: string | null;
  practice?: {
    enabled: SolanaNetwork[];
    devnet: NetworkProbe | null;
    testnet: NetworkProbe | null;
  };
  programs?: {
    solanaProgramId: string | null;
    evmContract: string | null;
  };
  providers?: {
    primary: string | null;
    fallback: string | null;
  };
}

export interface EvaluatedReadiness {
  checks: ReadinessCheck[];
  ready: boolean;
  blockers: string[];
  warnings: string[];
}

export function clusterFromGenesisHash(genesisHash: string | null): SolanaCluster {
  if (!genesisHash) return "unknown";
  return GENESIS_CLUSTERS[genesisHash] ?? "unknown";
}

export function endpointHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
}

export function isPublicRpcHost(host: string): boolean {
  return PUBLIC_RPC_HOSTS[host] === true;
}

/** Vendor inferred from the hostname; labels in env can drift from reality. */
export function providerFromHost(host: string): string {
  const normalized = host.toLowerCase();
  if (normalized.includes("helius")) return "helius";
  if (normalized.includes("alchemy")) return "alchemy";
  if (normalized.includes("triton")) return "triton";
  if (normalized.includes("quicknode")) return "quicknode";
  if (normalized.includes("solana.com")) return "public-solana";
  return normalized || "unknown";
}

export function expectedCluster(value: string): SolanaCluster {
  const normalized = value.trim().toLowerCase();
  if (normalized.includes("devnet")) return "devnet";
  if (normalized.includes("testnet")) return "testnet";
  if (normalized.includes("local")) return "localnet";
  return "mainnet-beta";
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

/** Pure checklist. Every FAIL is a reason not to take real payments yet. */
export function evaluateReadiness(input: ReadinessInput): EvaluatedReadiness {
  const { config, primary, fallback, payout, fees, blockhash, rentExemptLamports } = input;
  const checks: ReadinessCheck[] = [];
  const add = (check: ReadinessCheck) => checks.push(check);

  // ── RPC ────────────────────────────────────────────────────────────────
  if (!primary) {
    add({
      id: "rpc-primary-reachable",
      title: "Primary RPC reachable",
      status: "FAIL",
      detail: `No response from ${config.primaryHost}.`,
      remediation: "Set SOLANA_RPC_URL to a production endpoint and confirm it answers getHealth.",
    });
  } else if (!primary.healthy) {
    add({
      id: "rpc-primary-reachable",
      title: "Primary RPC reachable",
      status: "FAIL",
      detail: `${primary.host} responded in ${primary.latencyMs}ms${primary.error ? `: ${primary.error}` : " but reported unhealthy"}.`,
      remediation: "Check the provider status page and the API key; rotate the key if it is rejected.",
    });
  } else {
    add({
      id: "rpc-primary-reachable",
      title: "Primary RPC reachable",
      status: "PASS",
      detail: `${primary.host} healthy in ${primary.latencyMs}ms (slot ${primary.slot ?? "?"}, ${primary.version ?? "version unknown"}).`,
    });
  }

  const cluster = primary?.cluster ?? "unknown";
  if (cluster === "mainnet-beta") {
    add({
      id: "rpc-cluster-mainnet",
      title: "RPC is mainnet-beta",
      status: "PASS",
      detail: `Genesis hash ${primary?.genesisHash} is mainnet-beta.`,
    });
  } else {
    add({
      id: "rpc-cluster-mainnet",
      title: "RPC is mainnet-beta",
      status: "FAIL",
      detail: `Genesis hash resolves to ${cluster}${primary?.genesisHash ? ` (${primary.genesisHash})` : ""}.`,
      remediation: "Point SOLANA_RPC_URL at mainnet-beta; devnet/testnet balances and mints are worthless.",
    });
  }

  if (!config.primaryIsPublic) {
    add({
      id: "rpc-production-provider",
      title: "Production RPC provider",
      status: "PASS",
      detail: "The configured primary endpoint is not the public rate-limited endpoint.",
    });
  } else {
    const production = config.environment === "production";
    add({
      id: "rpc-production-provider",
      title: "Production RPC provider",
      status: production ? "FAIL" : "WARN",
      detail: `${config.primaryHost} is the public endpoint, which has no SLA and tight rate limits.`,
      remediation: "Use a paid RPC (Helius, Triton, QuickNode) with a key kept server-side only.",
    });
  }

  if (!config.fallbackConfigured) {
    add({
      id: "rpc-fallback",
      title: "Fallback RPC configured",
      status: "WARN",
      detail: "SOLANA_RPC_FALLBACK_URL is not set.",
      remediation: "Configure a second provider so a single RPC outage does not stop reads or payment checks.",
    });
  } else if (!fallback) {
    add({
      id: "rpc-fallback",
      title: "Fallback RPC configured",
      status: "WARN",
      detail: `Fallback ${config.fallbackHost ?? "endpoint"} did not answer.`,
      remediation: "Verify the fallback URL and key; a fallback that cannot answer is not a fallback.",
    });
  } else if (!fallback.healthy || fallback.cluster !== "mainnet-beta") {
    add({
      id: "rpc-fallback",
      title: "Fallback RPC configured",
      status: "WARN",
      detail: `Fallback ${fallback.host} is ${fallback.healthy ? fallback.cluster : "unhealthy"}.`,
      remediation: "The fallback must serve the same cluster; a devnet fallback cannot answer mainnet reads.",
    });
  } else {
    add({
      id: "rpc-fallback",
      title: "Fallback RPC configured",
      status: "PASS",
      detail: `${fallback.host} healthy in ${fallback.latencyMs}ms.`,
    });
  }

  if (config.fallbackConfigured && fallback && isPublicRpcHost(fallback.host)) {
    add({
      id: "rpc-fallback-production",
      title: "Fallback is not the public endpoint",
      status: "WARN",
      detail: `${fallback.host} is the public endpoint; a fallback without an SLA is not a production fallback.`,
      remediation: "Point the fallback at a second paid provider (for example Alchemy) with its own key.",
    });
  }

  // ── Optional Solana treasury wallet ────────────────────────────────────
  // Self-serve billing is hosted by Paystack; a Solana payout wallet is only
  // relevant when an operator explicitly configures one for onchain payouts.
  if (!config.payoutWallet) {
    add({
      id: "paystack-billing",
      title: "Billing does not require a Solana payout wallet",
      status: "PASS",
      detail: "Self-serve billing is hosted by Paystack. PAYOUT_WALLET is optional for onchain payout tooling.",
    });
  } else if (!isValidSolanaAddress(config.payoutWallet)) {
    add({
      id: "payout-wallet-valid",
      title: "Payout wallet is a valid Solana address",
      status: "FAIL",
      detail: `PAYOUT_WALLET ${config.payoutWallet} is not a base58 Solana address.`,
      remediation: "Copy the address from the wallet; never use a seed phrase or private key here.",
    });
  } else if (!payout) {
    add({
      id: "payout-wallet-onchain",
      title: "Payout wallet exists onchain",
      status: "FAIL",
      detail: "The payout wallet could not be read from the RPC.",
      remediation: "Fund the wallet with a small amount of SOL so it exists on mainnet, then re-check.",
    });
  } else if (payout.error) {
    add({
      id: "payout-wallet-onchain",
      title: "Payout wallet exists onchain",
      status: "FAIL",
      detail: `Could not read ${payout.address}: ${payout.error}`,
      remediation: "Confirm the RPC answers getAccountInfo for a known account, then re-check.",
    });
  } else if (!payout.exists) {
    add({
      id: "payout-wallet-onchain",
      title: "Payout wallet exists onchain",
      status: "FAIL",
      detail: `${payout.address} has no account on this cluster yet.`,
      remediation: "Send a small amount of SOL to the address to create it, then re-check.",
    });
  } else {
    add({
      id: "payout-wallet-onchain",
      title: "Payout wallet exists onchain",
      status: "PASS",
      detail: `${payout.address} holds ${payout.lamports ?? "?"} lamports (owner ${payout.owner ?? "unknown"}).`,
    });
  }

  if (config.usdcMint !== CANONICAL_USDC_MINT) {
    add({
      id: "usdc-mint-canonical",
      title: "USDC mint is the canonical mainnet mint",
      status: "FAIL",
      detail: `USDC_MINT is ${config.usdcMint}, not ${CANONICAL_USDC_MINT}.`,
      remediation: "Unset USDC_MINT (it defaults to canonical USDC) or correct the value; a devnet mint cannot settle real payments.",
    });
  } else {
    add({
      id: "usdc-mint-canonical",
      title: "USDC mint is the canonical mainnet mint",
      status: "PASS",
      detail: CANONICAL_USDC_MINT,
    });
  }

  if (config.payoutWallet && isValidSolanaAddress(config.payoutWallet) && payout) {
    if (payout.usdcError) {
      add({
        id: "usdc-token-account",
        title: "Payout wallet can receive USDC",
        status: "WARN",
        detail: `Could not read USDC accounts: ${payout.usdcError}`,
        remediation: "Retry when the RPC is healthy; this is an unknown, not a confirmed absence.",
      });
    } else if (payout.usdcAccounts.length === 0) {
      add({
        id: "usdc-token-account",
        title: "Payout wallet can receive USDC",
        status: "FAIL",
        detail: "No USDC token account exists for the payout wallet.",
        remediation:
          "Create the associated token account for the canonical USDC mint (a wallet can do this with a 0-value self-transfer or `spl-token create-account`).",
      });
    } else {
      const total = payout.usdcAccounts.reduce((sum, account) => sum + BigInt(account.amount), 0n);
      add({
        id: "usdc-token-account",
        title: "Payout wallet can receive USDC",
        status: "PASS",
        detail: `${payout.usdcAccounts.length} USDC account(s), ${total.toString()} base units, decimals ${payout.usdcAccounts[0].decimals}.`,
      });
    }
  }

  // ── Transaction landing conditions ─────────────────────────────────────
  if (!blockhash) {
    add({
      id: "blockhash-available",
      title: "Recent blockhash available",
      status: "WARN",
      detail: "Could not fetch a confirmed blockhash.",
      remediation: "Required before any transfer can be built; retry when the RPC is healthy.",
    });
  } else {
    add({
      id: "blockhash-available",
      title: "Recent blockhash available",
      status: "PASS",
      detail: `Blockhash ${blockhash.blockhash.slice(0, 8)}… valid through block height ${blockhash.lastValidBlockHeight}.`,
    });
  }

  if (!fees || fees.samples === 0) {
    add({
      id: "priority-fees",
      title: "Priority fee conditions observed",
      status: "WARN",
      detail: "No recent prioritization-fee samples returned for the payout account.",
      remediation: "Use getRecentPrioritizationFees (or the provider fee API) before sending mainnet transfers.",
    });
  } else if (config.priorityFeeCap !== null && fees.p75 > config.priorityFeeCap) {
    add({
      id: "priority-fees",
      title: "Priority fee conditions observed",
      status: "WARN",
      detail: `p75 is ${fees.p75} micro-lamports/CU, above the configured cap of ${config.priorityFeeCap}.`,
      remediation: "Raise SOLANA_MAX_PRIORITY_FEE_MICROLAMPORTS or wait for fees to fall; never send unbounded fees.",
    });
  } else {
    add({
      id: "priority-fees",
      title: "Priority fee conditions observed",
      status: "PASS",
      detail: `${fees.samples} samples: p50 ${fees.p50}, p75 ${fees.p75}, p90 ${fees.p90} micro-lamports/CU.`,
    });
  }

  if (rentExemptLamports) {
    add({
      id: "rent-exempt",
      title: "Rent-exempt token account balance known",
      status: "PASS",
      detail: `A 165-byte token account needs ${rentExemptLamports} lamports.`,
    });
  } else {
    add({
      id: "rent-exempt",
      title: "Rent-exempt token account balance known",
      status: "WARN",
      detail: "getMinimumBalanceForRentExemption did not answer.",
      remediation: "Confirm the RPC exposes the method; without it new token accounts can be created underfunded.",
    });
  }

  // ── Key hygiene ────────────────────────────────────────────────────────
  if (config.signingKeyInEnv.length > 0) {
    add({
      id: "signing-keys-not-in-app-env",
      title: "Signing keys are not in the application environment",
      status: "WARN",
      detail: `These variables look like signing material: ${config.signingKeyInEnv.join(", ")}.`,
      remediation:
        "Custody belongs in a signer/KMS outside the web process. The app only needs public addresses; rotate anything that leaked into env or logs.",
    });
  } else {
    add({
      id: "signing-keys-not-in-app-env",
      title: "Signing keys are not in the application environment",
      status: "PASS",
      detail: "No deployer/private-key variables are set for the web process.",
    });
  }

  // ── Cluster configuration agreement ────────────────────────────────────
  const expected = expectedCluster(config.clusterEnv);
  if (cluster !== "unknown" && cluster !== expected) {
    add({
      id: "cluster-config-agrees",
      title: "SOLANA_CLUSTER matches the RPC",
      status: "WARN",
      detail: `SOLANA_CLUSTER says ${expected}, the RPC is ${cluster}.`,
      remediation: "Set SOLANA_CLUSTER to the cluster the RPC actually serves; SIWS chain ids and links depend on it.",
    });
  } else {
    add({
      id: "cluster-config-agrees",
      title: "SOLANA_CLUSTER matches the RPC",
      status: "PASS",
      detail: `Both are ${cluster === "unknown" ? expected : cluster}.`,
    });
  }

  // ── Practice clusters and optional programs ────────────────────────────
  if (input.practice) {
    const probes: Array<["devnet" | "testnet", NetworkProbe | null]> = [
      ["devnet", input.practice.devnet],
      ["testnet", input.practice.testnet],
    ];
    for (const [network, probe] of probes) {
      if (!input.practice.enabled.includes(network)) {
        add({
          id: `practice-${network}`,
          title: `Practice ${network} disabled`,
          status: "PASS",
          detail: "Not in SOLANA_PRACTICE_NETWORKS.",
        });
      } else if (!probe) {
        add({
          id: `practice-${network}`,
          title: `Practice ${network} reachable`,
          status: "WARN",
          detail: `${network} is enabled but was not probed.`,
        });
      } else if (!probe.reachable || !probe.clusterOk) {
        add({
          id: `practice-${network}`,
          title: `Practice ${network} reachable`,
          status: "WARN",
          detail: `${probe.host} ${probe.reachable ? "serves the wrong cluster" : `unreachable: ${probe.error ?? "no response"}`}.`,
          remediation: `Set SOLANA_DEVNET_RPC_URL/SOLANA_TESTNET_RPC_URL to a healthy ${network} endpoint, or disable practice.`,
        });
      } else {
        add({
          id: `practice-${network}`,
          title: `Practice ${network} reachable`,
          status: "PASS",
          detail: `${probe.host} healthy in ${probe.latencyMs}ms (slot ${probe.slot ?? "?"}).`,
        });
      }
    }
    add({
      id: "practice-mainnet-isolation",
      title: "Practice transfers cannot target mainnet",
      status: "PASS",
      detail: `Practice allowlist: ${input.practice.enabled.join(", ") || "none"}; mainnet is never eligible.`,
    });
  }

  if (input.providers && (input.providers.primary || input.providers.fallback)) {
    const primaryVendor = providerFromHost(config.primaryHost);
    const fallbackVendor = fallback ? providerFromHost(fallback.host) : null;
    if (fallbackVendor && primaryVendor === fallbackVendor) {
      add({
        id: "rpc-provider-split",
        title: "Primary and fallback use different providers",
        status: "WARN",
        detail: `Both endpoints resolve to ${primaryVendor}; a provider-wide outage takes both down.`,
        remediation: "Use Helius as primary and Alchemy (or another provider) as fallback with separate keys.",
      });
    } else {
      add({
        id: "rpc-provider-split",
        title: "Primary and fallback use different providers",
        status: "PASS",
        detail: `primary ${primaryVendor} · fallback ${fallbackVendor ?? "not configured"}.`,
      });
    }
  }

  if (input.programs) {
    const solanaProgram = input.programs.solanaProgramId?.trim() || null;
    add({
      id: "evidence-registry-solana",
      title: "Solana evidence registry configured",
      status: solanaProgram && isValidSolanaAddress(solanaProgram) ? "PASS" : "WARN",
      detail: solanaProgram
        ? `${solanaProgram} (${isValidSolanaAddress(solanaProgram) ? "valid" : "invalid address"})`
        : "EVIDENCE_REGISTRY_PROGRAM_ID is not set; attestation APIs report CONFIGURATION_REQUIRED.",
      remediation: solanaProgram
        ? undefined
        : "Deploy programs/evidence-registry and set EVIDENCE_REGISTRY_PROGRAM_ID; optional for research-only operation.",
    });

    const evmContract = input.programs.evmContract?.trim() || null;
    add({
      id: "evidence-registry-evm",
      title: "EVM evidence registry configured",
      status: evmContract && /^0x[0-9a-fA-F]{40}$/.test(evmContract) ? "PASS" : "WARN",
      detail: evmContract
        ? `${evmContract} (${/^0x[0-9a-fA-F]{40}$/.test(evmContract) ? "valid" : "invalid address"})`
        : "EVM_EVIDENCE_REGISTRY_ADDRESS is not set; the EVM mirror is optional.",
      remediation: evmContract
        ? undefined
        : "Deploy contracts/evm with Foundry and set EVM_EVIDENCE_REGISTRY_ADDRESS/EVM_RPC_URL/EVM_CHAIN_ID; optional.",
    });
  }

  const blockers = checks.filter((check) => check.status === "FAIL").map((check) => check.id);
  const warnings = checks.filter((check) => check.status === "WARN").map((check) => check.id);
  return { checks, ready: blockers.length === 0, blockers, warnings };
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

function signingKeyVariables(): string[] {
  const names = ["DEPLOYER_PRIVATE_KEY", "PRIVATE_KEY", "SOLANA_PRIVATE_KEY", "PAYOUT_WALLET_PRIVATE_KEY"];
  return names.filter((name) => (process.env[name] ?? "").trim().length > 0);
}

export function readinessConfig(): ReadinessConfig {
  const primaryUrl = process.env.SOLANA_RPC_URL?.trim() || DEFAULT_RPC;
  const fallbackUrl = process.env.SOLANA_RPC_FALLBACK_URL?.trim() || "";
  const primaryHost = endpointHost(primaryUrl);
  const capRaw = process.env.SOLANA_MAX_PRIORITY_FEE_MICROLAMPORTS?.trim();
  const cap = capRaw && /^\d+$/.test(capRaw) ? Number(capRaw) : null;
  return {
    environment: process.env.NODE_ENV ?? "development",
    clusterEnv: process.env.SOLANA_CLUSTER ?? "mainnet",
    primaryHost,
    primaryIsPublic: isPublicRpcHost(primaryHost),
    fallbackConfigured: fallbackUrl.length > 0,
    fallbackHost: fallbackUrl ? endpointHost(fallbackUrl) : null,
    usdcMint: process.env.USDC_MINT?.trim() || CANONICAL_USDC_MINT,
    payoutWallet: process.env.PAYOUT_WALLET?.trim() || null,
    priorityFeeCap: cap !== null && Number.isSafeInteger(cap) ? cap : null,
    signingKeyInEnv: signingKeyVariables(),
  };
}

export async function probeEndpoint(url: string, timeoutMs = 12_000): Promise<EndpointProbe> {
  const host = endpointHost(url);
  const started = Date.now();
  try {
    const rpc = createSolanaRpc(url);
    const [health, genesisHash, slot, blockHeight, version] = await withTimeout(
      Promise.all([
        rpc.getHealth().send(),
        rpc.getGenesisHash().send(),
        rpc.getSlot({ commitment: "confirmed" }).send(),
        rpc.getBlockHeight({ commitment: "confirmed" }).send(),
        rpc.getVersion().send(),
      ]),
      timeoutMs,
    );
    return {
      host,
      cluster: clusterFromGenesisHash(genesisHash),
      healthy: health === "ok",
      latencyMs: Date.now() - started,
      genesisHash,
      slot: String(slot),
      blockHeight: String(blockHeight),
      version: version["solana-core"] ?? null,
      error: null,
    };
  } catch (err) {
    return {
      host,
      cluster: "unknown",
      healthy: false,
      latencyMs: Date.now() - started,
      genesisHash: null,
      slot: null,
      blockHeight: null,
      version: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

interface ParsedTokenAccount {
  account: {
    data?: unknown;
  };
}

function parsedUsdcAccounts(value: readonly ParsedTokenAccount[]): Array<{ address: string; amount: string; decimals: number }> {
  const accounts: Array<{ address: string; amount: string; decimals: number }> = [];
  for (const entry of value) {
    const data = entry.account.data as
      | { parsed?: { info?: { tokenAmount?: { amount?: unknown; decimals?: unknown } } } }
      | undefined;
    const tokenAmount = data?.parsed?.info?.tokenAmount;
    const amount = typeof tokenAmount?.amount === "string" ? tokenAmount.amount : null;
    const decimals = typeof tokenAmount?.decimals === "number" ? tokenAmount.decimals : 6;
    if (amount && /^\d+$/.test(amount)) {
      accounts.push({ address: "token-account", amount, decimals });
    }
  }
  return accounts;
}

export async function assessPayoutWallet(
  rpcUrl: string,
  wallet: string,
  mint: string,
  timeoutMs = 12_000,
): Promise<PayoutAssessment> {
  const rpc = createSolanaRpc(rpcUrl);
  try {
    const info = await withTimeout(rpc.getAccountInfo(address(wallet), { encoding: "base64" }).send(), timeoutMs);
    const value = info.value;
    let usdcAccounts: PayoutAssessment["usdcAccounts"] = [];
    let usdcError: string | null = null;
    if (value) {
      try {
        const tokenAccounts = await withTimeout(
          rpc
            .getTokenAccountsByOwner(address(wallet), { mint: address(mint) }, { encoding: "jsonParsed" })
            .send(),
          timeoutMs,
        );
        usdcAccounts = parsedUsdcAccounts(tokenAccounts.value as readonly ParsedTokenAccount[]);
      } catch (err) {
        usdcAccounts = [];
        usdcError = err instanceof Error ? err.message : String(err);
      }
    }
    return {
      address: wallet,
      exists: !!value,
      lamports: value ? String(value.lamports) : null,
      owner: value ? String(value.owner) : null,
      executable: value ? Boolean(value.executable) : false,
      usdcAccounts,
      usdcError,
      error: null,
    };
  } catch (err) {
    return {
      address: wallet,
      exists: false,
      lamports: null,
      owner: null,
      executable: false,
      usdcAccounts: [],
      usdcError: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function readFees(rpcUrl: string, wallet: string, timeoutMs = 12_000): Promise<FeeSummary | null> {
  try {
    const rpc = createSolanaRpc(rpcUrl);
    const samples = await withTimeout(
      rpc.getRecentPrioritizationFees([address(wallet)]).send(),
      timeoutMs,
    );
    const values = samples
      .map((sample) => Number(sample.prioritizationFee))
      .filter((value) => Number.isFinite(value) && value >= 0)
      .sort((a, b) => a - b);
    if (values.length === 0) return null;
    return {
      samples: values.length,
      p50: percentile(values, 50),
      p75: percentile(values, 75),
      p90: percentile(values, 90),
      max: values[values.length - 1],
      unit: "micro-lamports",
    };
  } catch {
    return null;
  }
}

export async function readBlockhash(rpcUrl: string, timeoutMs = 12_000): Promise<BlockhashSummary | null> {
  try {
    const rpc = createSolanaRpc(rpcUrl);
    const latest = await withTimeout(rpc.getLatestBlockhash({ commitment: "confirmed" }).send(), timeoutMs);
    return {
      blockhash: latest.value.blockhash,
      lastValidBlockHeight: String(latest.value.lastValidBlockHeight),
      fetchedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function readRentExemption(rpcUrl: string, bytes = 165n, timeoutMs = 12_000): Promise<string | null> {
  try {
    const rpc = createSolanaRpc(rpcUrl);
    const lamports = await withTimeout(rpc.getMinimumBalanceForRentExemption(bytes).send(), timeoutMs);
    return String(lamports);
  } catch {
    return null;
  }
}

export interface MainnetReadinessReport extends EvaluatedReadiness {
  generatedAt: string;
  scope: string;
  cluster: SolanaCluster;
  config: ReadinessConfig;
  primary: EndpointProbe | null;
  fallback: EndpointProbe | null;
  payout: PayoutAssessment | null;
  fees: FeeSummary | null;
  blockhash: BlockhashSummary | null;
  rentExemptLamports: string | null;
  practice: {
    enabled: SolanaNetwork[];
    devnet: NetworkProbe | null;
    testnet: NetworkProbe | null;
  };
  programs: {
    solanaProgramId: string | null;
    evmContract: string | null;
  };
  providers: {
    primary: string | null;
    fallback: string | null;
  };
}

/**
 * Collects live evidence and evaluates the checklist. Read-only: no signing,
 * no deployment, no transfer. A thrown RPC error becomes a FAIL/WARN check.
 */
export async function collectMainnetReadiness(opts?: { timeoutMs?: number }): Promise<MainnetReadinessReport> {
  const timeoutMs = opts?.timeoutMs ?? 12_000;
  const config = readinessConfig();
  const primaryUrl = process.env.SOLANA_RPC_URL?.trim() || DEFAULT_RPC;
  const fallbackUrl = process.env.SOLANA_RPC_FALLBACK_URL?.trim() || "";

  const [primary, fallback] = await Promise.all([
    probeEndpoint(primaryUrl, timeoutMs),
    fallbackUrl ? probeEndpoint(fallbackUrl, timeoutMs) : Promise.resolve(null),
  ]);

  const practiceEnabled = practiceNetworks();
  const [practiceDevnet, practiceTestnet] = await Promise.all([
    practiceEnabled.includes("devnet") ? probeNetwork("devnet", timeoutMs) : Promise.resolve(null),
    practiceEnabled.includes("testnet") ? probeNetwork("testnet", timeoutMs) : Promise.resolve(null),
  ]);
  const practice = {
    enabled: practiceEnabled,
    devnet: practiceDevnet,
    testnet: practiceTestnet,
  };
  const programs = {
    // The attestation surface targets the official Solana Attestation Service
    // program (same address on devnet and mainnet); the evidence-registry
    // override is retained for a custom deployment.
    solanaProgramId:
      process.env.EVIDENCE_REGISTRY_PROGRAM_ID?.trim() ||
      process.env.SAS_PROGRAM_ID?.trim() ||
      "22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG",
    evmContract: process.env.EVM_EVIDENCE_REGISTRY_ADDRESS?.trim() || null,
  };
  const providers = {
    primary: process.env.SOLANA_RPC_PROVIDER?.trim() || null,
    fallback: process.env.SOLANA_RPC_FALLBACK_PROVIDER?.trim() || null,
  };

  const payoutValid = !!config.payoutWallet && isValidSolanaAddress(config.payoutWallet);
  const [payout, fees, blockhash, rentExemptLamports] = await Promise.all([
    config.payoutWallet && payoutValid
      ? assessPayoutWallet(primaryUrl, config.payoutWallet, config.usdcMint, timeoutMs)
      : Promise.resolve(null),
    config.payoutWallet && payoutValid
      ? readFees(primaryUrl, config.payoutWallet, timeoutMs)
      : Promise.resolve(null),
    readBlockhash(primaryUrl, timeoutMs),
    readRentExemption(primaryUrl, 165n, timeoutMs),
  ]);

  const evaluated = evaluateReadiness({
    config,
    primary,
    fallback,
    payout,
    fees,
    blockhash,
    rentExemptLamports,
    practice,
    programs,
    providers,
  });
  return {
    ...evaluated,
    generatedAt: new Date().toISOString(),
    scope: "Solana payments, wallet sign-in, onchain reads, practice clusters and evidence registries",
    cluster: primary.cluster,
    config,
    primary,
    fallback,
    payout,
    fees,
    blockhash,
    rentExemptLamports,
    practice,
    programs,
    providers,
  };
}
