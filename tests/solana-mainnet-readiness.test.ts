// Mainnet readiness checklist — pure evaluation, no network.

import { describe, expect, test } from "bun:test";
import {
  CANONICAL_USDC_MINT,
  SOLANA_DEVNET_GENESIS_HASH,
  SOLANA_MAINNET_GENESIS_HASH,
  clusterFromGenesisHash,
  endpointHost,
  evaluateReadiness,
  type EvaluatedReadiness,
  type ReadinessConfig,
  type ReadinessInput,
} from "@/lib/solana/mainnet";

const config: ReadinessConfig = {
  environment: "production",
  clusterEnv: "mainnet",
  primaryHost: "mainnet.helius-rpc.com",
  primaryIsPublic: false,
  fallbackConfigured: true,
  fallbackHost: "solana-mainnet.triton.one",
  usdcMint: CANONICAL_USDC_MINT,
  payoutWallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  priorityFeeCap: 100_000,
  signingKeyInEnv: [],
};

const input: ReadinessInput = {
  config,
  primary: {
    host: "mainnet.helius-rpc.com",
    cluster: "mainnet-beta",
    healthy: true,
    latencyMs: 42,
    genesisHash: SOLANA_MAINNET_GENESIS_HASH,
    slot: "1",
    blockHeight: "1",
    version: "2.3.0",
    error: null,
  },
  fallback: {
    host: "solana-mainnet.triton.one",
    cluster: "mainnet-beta",
    healthy: true,
    latencyMs: 55,
    genesisHash: SOLANA_MAINNET_GENESIS_HASH,
    slot: "1",
    blockHeight: "1",
    version: "2.3.0",
    error: null,
  },
  payout: {
    address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    exists: true,
    lamports: "1000000",
    owner: "11111111111111111111111111111111",
    executable: false,
    usdcAccounts: [{ address: "token-account", amount: "0", decimals: 6 }],
    usdcError: null,
    error: null,
  },
  fees: { samples: 20, p50: 100, p75: 500, p90: 900, max: 2000, unit: "micro-lamports" },
  blockhash: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: "250", fetchedAt: new Date().toISOString() },
  rentExemptLamports: "2039280",
};

function statusOf(result: EvaluatedReadiness, id: string) {
  return result.checks.find((check) => check.id === id)?.status;
}

describe("evaluateReadiness", () => {
  test("a fully configured mainnet deployment is ready", () => {
    const result = evaluateReadiness(input);
    expect(result.ready).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.checks.every((check) => check.status === "PASS")).toBe(true);
  });

  test("a devnet RPC is a blocker even when every other check passes", () => {
    const result = evaluateReadiness({
      ...input,
      primary: {
        ...input.primary!,
        cluster: "devnet",
        genesisHash: SOLANA_DEVNET_GENESIS_HASH,
      },
    });
    expect(result.ready).toBe(false);
    expect(result.blockers).toContain("rpc-cluster-mainnet");
    expect(statusOf(result, "rpc-cluster-mainnet")).toBe("FAIL");
  });

  test("the public endpoint is a blocker in production and a warning otherwise", () => {
    const publicHost = "api.mainnet-beta.solana.com";
    const production = evaluateReadiness({
      ...input,
      config: { ...config, primaryHost: publicHost, primaryIsPublic: true },
      primary: { ...input.primary!, host: publicHost },
    });
    expect(statusOf(production, "rpc-production-provider")).toBe("FAIL");

    const development = evaluateReadiness({
      ...input,
      config: { ...config, environment: "development", primaryHost: publicHost, primaryIsPublic: true },
      primary: { ...input.primary!, host: publicHost },
    });
    expect(statusOf(development, "rpc-production-provider")).toBe("WARN");
    expect(development.ready).toBe(true);
  });

  test("a non-canonical USDC mint blocks billing readiness", () => {
    const result = evaluateReadiness({
      ...input,
      config: { ...config, usdcMint: "So11111111111111111111111111111111111111112" },
    });
    expect(result.blockers).toContain("usdc-mint-canonical");
  });

  test("a payout wallet without a USDC account is a blocker", () => {
    const result = evaluateReadiness({
      ...input,
      payout: { ...input.payout!, usdcAccounts: [] },
    });
    expect(result.blockers).toContain("usdc-token-account");
  });

  test("a missing payout wallet and a missing fallback are reported separately", () => {
    const result = evaluateReadiness({
      ...input,
      config: { ...config, payoutWallet: null, fallbackConfigured: false, fallbackHost: null },
      payout: null,
      fallback: null,
    });
    expect(result.blockers).not.toContain("payout-wallet-configured");
    expect(result.checks.some((c) => c.id === "paystack-billing" && c.status === "PASS")).toBe(true);
    expect(result.warnings).toContain("rpc-fallback");
  });

  test("a fee above the configured cap warns but does not block", () => {
    const result = evaluateReadiness({
      ...input,
      fees: { samples: 5, p50: 10, p75: 200_000, p90: 400_000, max: 500_000, unit: "micro-lamports" },
    });
    expect(statusOf(result, "priority-fees")).toBe("WARN");
    expect(result.ready).toBe(true);
  });

  test("signing material in the web environment warns", () => {
    const result = evaluateReadiness({
      ...input,
      config: { ...config, signingKeyInEnv: ["DEPLOYER_PRIVATE_KEY"] },
    });
    expect(statusOf(result, "signing-keys-not-in-app-env")).toBe("WARN");
  });

  test("SOLANA_CLUSTER disagreeing with the RPC warns", () => {
    const result = evaluateReadiness({
      ...input,
      config: { ...config, clusterEnv: "devnet" },
    });
    expect(statusOf(result, "cluster-config-agrees")).toBe("WARN");
  });

  test("an unreachable practice cluster warns but does not block production", () => {
    const result = evaluateReadiness({
      ...input,
      practice: {
        enabled: ["devnet", "testnet"],
        devnet: {
          network: "devnet",
          host: "api.devnet.solana.com",
          reachable: false,
          clusterOk: false,
          latencyMs: 8000,
          slot: null,
          version: null,
          error: "timed out",
        },
        testnet: null,
      },
    });
    expect(statusOf(result, "practice-devnet")).toBe("WARN");
    expect(statusOf(result, "practice-mainnet-isolation")).toBe("PASS");
    expect(result.ready).toBe(true);
  });

  test("unconfigured registries warn without blocking research-only operation", () => {
    const result = evaluateReadiness({
      ...input,
      programs: { solanaProgramId: null, evmContract: null },
    });
    expect(statusOf(result, "evidence-registry-solana")).toBe("WARN");
    expect(statusOf(result, "evidence-registry-evm")).toBe("WARN");
    expect(result.ready).toBe(true);
  });

  test("primary and fallback on the same vendor warn", () => {
    const result = evaluateReadiness({
      ...input,
      config: { ...config, fallbackHost: "mainnet.helius-rpc.com" },
      fallback: { ...input.fallback!, host: "mainnet.helius-rpc.com" },
      providers: { primary: "helius", fallback: "helius" },
    });
    expect(statusOf(result, "rpc-provider-split")).toBe("WARN");
  });

  test("a public fallback warns even when the label says otherwise", () => {
    const result = evaluateReadiness({
      ...input,
      config: { ...config, fallbackHost: "api.mainnet-beta.solana.com" },
      fallback: { ...input.fallback!, host: "api.mainnet-beta.solana.com" },
      providers: { primary: "helius", fallback: "alchemy" },
    });
    expect(statusOf(result, "rpc-fallback-production")).toBe("WARN");
  });
});

describe("cluster identity", () => {
  test("maps known genesis hashes and treats everything else as unknown", () => {
    expect(clusterFromGenesisHash(SOLANA_MAINNET_GENESIS_HASH)).toBe("mainnet-beta");
    expect(clusterFromGenesisHash(SOLANA_DEVNET_GENESIS_HASH)).toBe("devnet");
    expect(clusterFromGenesisHash("deadbeef")).toBe("unknown");
    expect(clusterFromGenesisHash(null)).toBe("unknown");
  });

  test("reports the host only, never an API key from the URL", () => {
    expect(endpointHost("https://mainnet.helius-rpc.com/?api-key=super-secret")).toBe(
      "mainnet.helius-rpc.com",
    );
  });
});
