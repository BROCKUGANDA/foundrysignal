// Asset classification: canonical stablecoin identity and Token-2022 feature
// explanations. Pure functions: no network, no database.

import { describe, expect, test } from "bun:test";
import { classifyTokenAsset } from "@/lib/solana/asset-class";

describe("classifyTokenAsset", () => {
  test("recognizes canonical stablecoins by mint, not symbol", () => {
    const usdc = classifyTokenAsset({ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" });
    expect(usdc.assetClass).toBe("STABLECOIN");
    expect(usdc.knownSymbol).toBe("USDC");
    const usdt = classifyTokenAsset({ mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" });
    expect(usdt.assetClass).toBe("STABLECOIN");
    expect(usdt.knownSymbol).toBe("USDT");
  });

  test("an unknown mint stays a plain token with no guessed symbol", () => {
    const profile = classifyTokenAsset({ mint: "So11111111111111111111111111111111111111112" });
    expect(profile.assetClass).toBe("TOKEN");
    expect(profile.knownSymbol).toBeNull();
    expect(profile.tokenizedFeatures).toEqual([]);
  });

  test("Token-2022 extensions become explained features, deduplicated, case-insensitive", () => {
    const profile = classifyTokenAsset({
      mint: "SomeMint111111111111111111111111111111111111",
      extensions: ["TransferFeeConfig", "transferfeeconfig", "PermanentDelegate", "UnknownExtension"],
    });
    expect(profile.tokenizedFeatures.length).toBe(2);
    expect(profile.tokenizedFeatures.map((f) => f.explanation)).toContain(
      "A permanent delegate can move or burn any holder's tokens.",
    );
  });

  test("null extensions are tolerated", () => {
    expect(classifyTokenAsset({ mint: "abc", extensions: null }).tokenizedFeatures).toEqual([]);
  });
});
