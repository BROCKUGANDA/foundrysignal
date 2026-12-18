// EVM adapter — real onchain reads via viem (Ethereum & EVM-compatible chains).
// Honest states: no RPC configured → provider reports MISCONFIGURED; no synthetic
// chain data is ever produced. Signing is always done in the user's wallet.

import {
  createPublicClient,
  http,
  getAddress,
  isAddress,
  type PublicClient,
  type Chain,
} from "viem";
import { mainnet } from "viem/chains";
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
}

const ERC20_ABI = [
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

function validateAddress(candidate: string): `0x${string}` {
  if (!isAddress(candidate)) {
    throw new ProviderError("PERMANENT", `Malformed EVM address: ${candidate}`, false);
  }
  return getAddress(candidate);
}

export class EvmAdapter {
  private client: PublicClient;
  private chain: Chain;
  private configured: boolean;

  constructor(opts?: { chain?: Chain; rpcUrl?: string }) {
    this.chain = opts?.chain ?? mainnet;
    const url = opts?.rpcUrl ?? process.env.EVM_RPC_URL;
    this.configured = Boolean(url);
    this.client = createPublicClient({
      chain: this.chain,
      transport: http(url ?? undefined),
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
      await this.client.getBlockNumber();
      return "HEALTHY";
    } catch {
      return "DEGRADED";
    }
  }

  async getBalance(addressStr: string): Promise<EvmBalance> {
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
    const addr = validateAddress(addressStr);
    const [symbol, name, decimals, totalSupply] = await Promise.all([
      this.client.readContract({ address: addr, abi: ERC20_ABI, functionName: "symbol" }).catch(() => null),
      this.client.readContract({ address: addr, abi: ERC20_ABI, functionName: "name" }).catch(() => null),
      this.client.readContract({ address: addr, abi: ERC20_ABI, functionName: "decimals" }).catch(() => null),
      this.client.readContract({ address: addr, abi: ERC20_ABI, functionName: "totalSupply" }).catch(() => null),
    ]);
    return {
      address: addr,
      chainId: this.chain.id,
      symbol: typeof symbol === "string" ? symbol : null,
      name: typeof name === "string" ? name : null,
      decimals: typeof decimals === "number" ? decimals : null,
      totalSupply: typeof totalSupply === "bigint" ? totalSupply.toString() : null,
    };
  }

  async getTransactionStatus(hash: `0x${string}`): Promise<{ confirmed: boolean; blockNumber: string | null; status: string }> {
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
}

export function isValidEvmAddress(candidate: string): boolean {
  return isAddress(candidate);
}
