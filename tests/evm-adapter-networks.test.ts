import { describe, expect, test } from "bun:test";
import { sepolia } from "viem/chains";
import { EvmAdapter } from "@/lib/providers/evm";

const ADDRESS = "0x52908400098527886E0F7030069857D2E4169EE7";
const BYTECODE = "0x6001600055";

describe("chain-specific EVM RPC adapter", () => {
  test("reports missing RPC configuration and never issues a default public RPC request", async () => {
    const adapter = new EvmAdapter({ chain: sepolia, rpcUrl: null });
    expect(adapter.isConfigured).toBe(false);
    expect(await adapter.getHealth()).toBe("MISCONFIGURED");
    await expect(adapter.getTokenInfo(ADDRESS)).rejects.toMatchObject({ kind: "PERMANENT" });
  });

  test("returns chain, block, time and per-method result states from the selected RPC", async () => {
    const readContract = async ({ functionName }: { functionName: string }) => {
      if (functionName === "name") return "Example Token";
      if (functionName === "symbol") throw new Error("provider error");
      if (functionName === "decimals") return 18;
      return 1_000_000_000_000n;
    };
    const client = {
      getCode: async () => BYTECODE,
      getBlockNumber: async () => 99_123n,
      getChainId: async () => sepolia.id,
      getBalance: async () => 0n,
      readContract,
      getTransactionReceipt: async () => { throw new Error("not found"); },
    };
    const adapter = new EvmAdapter({
      chain: sepolia,
      rpcUrl: "https://sepolia.rpc.example.invalid",
      client: client as never,
    });
    const result = await adapter.getTokenInfo(ADDRESS);

    expect(result.chainId).toBe(11155111);
    expect(result.address).toBe(ADDRESS);
    expect(result.contractStatus).toBe("DEPLOYED");
    expect(result.blockNumber).toBe("99123");
    expect(result.providerId).toBe("evm-rpc:eip155:11155111");
    expect(result.observedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.symbol).toBeNull();
    expect(result.fieldStatus?.symbol).toBe("CALL_FAILED");
    expect(result.totalSupply).toBe("1000000000000");
  });

  test("rejects an RPC endpoint whose reported chain differs from the selected chain", async () => {
    const client = {
      getCode: async () => BYTECODE,
      getBlockNumber: async () => 99n,
      getChainId: async () => 1,
      getBalance: async () => 0n,
      readContract: async () => "unexpected",
      getTransactionReceipt: async () => { throw new Error("not found"); },
    };
    const adapter = new EvmAdapter({ chain: sepolia, rpcUrl: "https://wrong-chain.example.invalid", client: client as never });
    await expect(adapter.getTokenInfo(ADDRESS)).rejects.toMatchObject({ kind: "PERMANENT" });
  });
});