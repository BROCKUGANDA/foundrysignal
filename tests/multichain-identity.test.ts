import { describe, expect, test } from "bun:test";
import { chainAssetKey, canonicalizeChainAddress, getEvmChainReference, getChainConfig } from "@/lib/chains/registry";

describe("multichain asset identity", () => {
  test("maps internal references to Wallet Standard and EIP-1193 identifiers", () => {
    expect(getChainConfig("solana:mainnet-beta")?.walletChain).toBe("solana:mainnet");
    expect(getChainConfig("solana:devnet")?.walletChain).toBe("solana:devnet");
    expect(getChainConfig("eip155:1")?.walletChain).toBe("0x1");
    expect(getEvmChainReference("0xaa36a7")).toBe("eip155:11155111");
    expect(getEvmChainReference("0x5")).toBeNull();
  });

  test("canonicalizes EVM addresses while preserving Solana's case-sensitive address form", () => {
    const checksum = "0x52908400098527886E0F7030069857D2E4169EE7";
    expect(canonicalizeChainAddress("eip155:1", checksum.toLowerCase())).toBe(checksum);
    expect(canonicalizeChainAddress("solana:mainnet-beta", "So11111111111111111111111111111111111111112"))
      .toBe("So11111111111111111111111111111111111111112");
    expect(() => canonicalizeChainAddress("eip155:1", "0x52908400098527886e0F7030069857D2E4169EE7")).toThrow(/checksum/i);
  });

  test("same address bytes on different networks have different canonical keys", () => {
    const address = "0x52908400098527886e0f7030069857d2e4169ee7";
    expect(chainAssetKey("eip155:1", address)).not.toBe(chainAssetKey("eip155:11155111", address));
  });
});