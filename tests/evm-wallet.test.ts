import { describe, expect, test } from "bun:test";
import {
  connectEvmProvider,
  getEvmNetworkForChainId,
  normalizeEvmAddress,
  type Eip1193Provider,
} from "@/lib/client/evm-wallet";

const CHECKSUMMED = "0x52908400098527886E0F7030069857D2E4169EE7";

describe("EVM wallet protocol helpers", () => {
  test("accepts the configured EIP-1193 chain ids and rejects unknown networks", () => {
    expect(getEvmNetworkForChainId("0x1")?.chainId).toBe(1);
    expect(getEvmNetworkForChainId("0xaa36a7")?.chainId).toBe(11155111);
    expect(getEvmNetworkForChainId("0x5")).toBeNull();
    expect(getEvmNetworkForChainId("not-hex")).toBeNull();
  });

  test("normalizes lowercase addresses and rejects invalid mixed-case checksums", () => {
    const invalidChecksum = CHECKSUMMED.replace(/[a-fA-F]/, (character) =>
      character === character.toLowerCase() ? character.toUpperCase() : character.toLowerCase(),
    );
    expect(normalizeEvmAddress(CHECKSUMMED.toLowerCase())).toBe(CHECKSUMMED);
    expect(normalizeEvmAddress(CHECKSUMMED)).toBe(CHECKSUMMED);
    expect(() => normalizeEvmAddress(invalidChecksum)).toThrow(/checksum/i);
    expect(() => normalizeEvmAddress("0xinvalid")).toThrow();
  });

  test("connects only on explicit request and verifies returned account and provider chain", async () => {
    const calls: string[] = [];
    const provider: Eip1193Provider = {
      request: async ({ method }) => {
        calls.push(method);
        if (method === "eth_requestAccounts") return [CHECKSUMMED.toLowerCase()];
        if (method === "eth_chainId") return "0xaa36a7";
        throw new Error(`Unexpected RPC method: ${method}`);
      },
    };

    expect(calls).toEqual([]);
    const connection = await connectEvmProvider(provider);
    expect(calls).toEqual(["eth_requestAccounts", "eth_chainId"]);
    expect(connection.accounts).toEqual([CHECKSUMMED]);
    expect(connection.selectedAddress).toBe(CHECKSUMMED);
    expect(connection.network?.chainId).toBe(11155111);
  });

  test("does not connect when the wallet returns no account", async () => {
    const provider: Eip1193Provider = {
      request: async ({ method }) => method === "eth_requestAccounts" ? [] : "0x1",
    };
    await expect(connectEvmProvider(provider)).rejects.toThrow(/account/i);
  });

  test("requires explicit selection when a wallet authorizes multiple accounts", async () => {
    const second = "0xde709f2102306220921060314715629080e2fb77";
    const provider: Eip1193Provider = {
      request: async ({ method }) => method === "eth_requestAccounts" ? [CHECKSUMMED.toLowerCase(), second] : "0x1",
    };
    const connection = await connectEvmProvider(provider);

    expect(connection.accounts).toEqual([CHECKSUMMED, second]);
    expect(connection.selectedAddress).toBeNull();
  });
});