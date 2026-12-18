// EVM adapter — real onchain reads via viem (Ethereum & EVM-compatible chains).
// Honest states: no RPC configured → provider reports MISCONFIGURED; no synthetic
// chain data is ever produced. Signing is always done in the user's wallet.

import {
  createPublicClient,
  http,
  getAddress,
  custom,
  type PublicClient,
  type Chain,
} from "viem";
import { mainnet, sepolia } from "viem/chains";
import { ProviderError, type ProviderHealthState } from "./framework";

export interface EvmChainInfo {
  id: number;
  name: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
}

export interface EvmBalance {
  address: string;
  chainId: number;
  balanceWei: string;
  blockNumber: string;
}

export interface EvmTokenInfo {
  address: string;
  chainId: number;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  totalSupply: string | null;
  contractStatus?: "DEPLOYED" | "NOT_DEPLOYED";
  providerId?: string;
  blockNumber?: string | null;
  observedAt?: string;
  fieldStatus?: {
    symbol: "AVAILABLE" | "CALL_FAILED" | "INVALID_RESPONSE" | "NOT_APPLICABLE";
    name: "AVAILABLE" | "CALL_FAILED" | "INVALID_RESPONSE" | "NOT_APPLICABLE";
    decimals: "AVAILABLE" | "CALL_FAILED" | "INVALID_RESPONSE" | "NOT_APPLICABLE";
    totalSupply: "AVAILABLE" | "CALL_FAILED" | "INVALID_RESPONSE" | "NOT_APPLICABLE";
  };
  limitations?: string[];
}

const ERC20_ABI = [
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

function validateAddress(candidate: string): `0x${string}` {
  if (!/^0x[0-9a-f]{40}$/i.test(candidate)) throw new ProviderError("PERMANENT", "Malformed EVM address", false);
  const checksummed = getAddress(candidate);
  const body = candidate.slice(2);
  if (/[a-f]/.test(body) && /[A-F]/.test(body) && candidate !== checksummed) {
    throw new ProviderError("PERMANENT", "EVM address checksum is invalid", false);
  }
  return checksummed;
}

export class EvmAdapter {
  private client: PublicClient;
  private chain: Chain;
  private configured: boolean;

  constructor(opts?: { chain?: Chain; rpcUrl?: string | null; client?: PublicClient }) {
    this.chain = opts?.chain ?? mainnet;
    const url = opts && Object.hasOwn(opts, "rpcUrl")
      ? opts.rpcUrl ?? undefined
      : this.chain.id === sepolia.id
        ? process.env.EVM_SEPOLIA_RPC_URL?.trim() || undefined
        : this.chain.id === mainnet.id
          ? process.env.EVM_RPC_URL?.trim() || undefined
          : undefined;
    this.configured = Boolean(url);
    this.client = opts?.client ?? createPublicClient({
      chain: this.chain,
      transport: url
        ? http(url, { timeout: 10_000, retryCount: 0 })
        : custom({ async request() { throw new ProviderError("PERMANENT", "EVM RPC is not configured", false); } }),
    });
  }

  get chainInfo(): EvmChainInfo {
    return {
      id: this.chain.id,
      name: this.chain.name,
      nativeCurrency: this.chain.nativeCurrency,
    };
  }

  get isConfigured(): boolean {
    return this.configured;
  }

  async getHealth(): Promise<ProviderHealthState> {
    if (!this.configured) return "MISCONFIGURED";
    try {
      const actualChainId = await this.client.getChainId();
      if (actualChainId !== this.chain.id) return "MISCONFIGURED";
      await this.client.getBlockNumber();
      return "HEALTHY";
    } catch {
      return "DEGRADED";
    }
  }

  async getBalance(addressStr: string): Promise<EvmBalance> {
    this.requireConfigured();
    await this.requireProviderChain();
    const addr = validateAddress(addressStr);
    const balance = await this.client.getBalance({ address: addr });
    const blockNumber = await this.client.getBlockNumber();
    return {
      address: addr,
      chainId: this.chain.id,
      balanceWei: balance.toString(),
      blockNumber: blockNumber.toString(),
    };
  }

  async getTokenInfo(addressStr: string): Promise<EvmTokenInfo> {
    this.requireConfigured();
    await this.requireProviderChain();
    const addr = validateAddress(addressStr);
    let code: string | undefined;
    let blockNumber: bigint;
    try {
      [code, blockNumber] = await Promise.all([
        this.client.getCode({ address: addr }),
        this.client.getBlockNumber(),
      ]);
    } catch {
      throw new ProviderError("NETWORK", "EVM RPC read failed", true);
    }
    const providerId = `evm-rpc:eip155:${this.chain.id}`;
    const observedAt = new Date().toISOString();
    if (!code || code === "0x") {
      return {
        address: addr,
        chainId: this.chain.id,
        symbol: null,
        name: null,
        decimals: null,
        totalSupply: null,
        contractStatus: "NOT_DEPLOYED",
        providerId,
        blockNumber: blockNumber.toString(),
        observedAt,
        fieldStatus: { symbol: "NOT_APPLICABLE", name: "NOT_APPLICABLE", decimals: "NOT_APPLICABLE", totalSupply: "NOT_APPLICABLE" },
        limitations: ["No bytecode was returned at this address on the selected chain."],
      };
    }

    const reads = await Promise.allSettled([
      Promise.resolve().then(() => this.client.readContract({ address: addr, abi: ERC20_ABI, functionName: "symbol" })),
      Promise.resolve().then(() => this.client.readContract({ address: addr, abi: ERC20_ABI, functionName: "name" })),
      Promise.resolve().then(() => this.client.readContract({ address: addr, abi: ERC20_ABI, functionName: "decimals" })),
      Promise.resolve().then(() => this.client.readContract({ address: addr, abi: ERC20_ABI, functionName: "totalSupply" })),
    ]);
    const symbol = reads[0].status === "fulfilled" && typeof reads[0].value === "string" && reads[0].value.length <= 64 ? reads[0].value : null;
    const name = reads[1].status === "fulfilled" && typeof reads[1].value === "string" && reads[1].value.length <= 256 ? reads[1].value : null;
    const decimals = reads[2].status === "fulfilled" && typeof reads[2].value === "number" && Number.isInteger(reads[2].value) && reads[2].value >= 0 && reads[2].value <= 255 ? reads[2].value : null;
    const totalSupply = reads[3].status === "fulfilled" && typeof reads[3].value === "bigint" && reads[3].value >= 0n && reads[3].value.toString().length <= 80 ? reads[3].value.toString() : null;
    const status = (index: number, valid: boolean) => reads[index].status === "rejected" ? "CALL_FAILED" as const : valid ? "AVAILABLE" as const : "INVALID_RESPONSE" as const;
    return {
      address: addr,
      chainId: this.chain.id,
      symbol,
      name,
      decimals,
      totalSupply,
      contractStatus: "DEPLOYED",
      providerId,
      blockNumber: blockNumber.toString(),
      observedAt,
      fieldStatus: {
        symbol: status(0, symbol !== null),
        name: status(1, name !== null),
        decimals: status(2, decimals !== null),
        totalSupply: status(3, totalSupply !== null),
      },
      limitations: ["ERC-20 interface reads do not verify venture association or contract safety."],
    };
  }

  async getTransactionStatus(hash: `0x${string}`): Promise<{ confirmed: boolean; blockNumber: string | null; status: string }> {
    this.requireConfigured();
    await this.requireProviderChain();
    try {
      const receipt = await this.client.getTransactionReceipt({ hash });
      return {
        confirmed: true,
        blockNumber: receipt.blockNumber.toString(),
        status: receipt.status,
      };
    } catch {
      return { confirmed: false, blockNumber: null, status: "PENDING" };
    }
  }

  private requireConfigured(): void {
    if (!this.configured) throw new ProviderError("PERMANENT", `EVM RPC for ${this.chain.name} is not configured`, false);
  }

  private async requireProviderChain(): Promise<void> {
    let actualChainId: number;
    try {
      actualChainId = await this.client.getChainId();
    } catch {
      throw new ProviderError("NETWORK", "Could not verify the configured EVM RPC chain id", true);
    }
    if (actualChainId !== this.chain.id) {
      throw new ProviderError("PERMANENT", `Configured EVM RPC reports chain ${actualChainId}, expected ${this.chain.id}`, false);
    }
  }
}

export function isValidEvmAddress(candidate: string): boolean {
  try {
    validateAddress(candidate);
    return true;
  } catch {
    return false;
  }
}
