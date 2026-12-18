import { describe, expect, test } from "bun:test";
import { SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM, tokenProgramForOwner } from "@/lib/providers/solana";

describe("Solana token program identity", () => {
  test("recognizes canonical SPL Token and Token-2022 program IDs", () => {
    expect(tokenProgramForOwner(SPL_TOKEN_PROGRAM)).toBe("SPL_TOKEN");
    expect(tokenProgramForOwner(TOKEN_2022_PROGRAM)).toBe("TOKEN_2022");
  });

  test("rejects unknown owners instead of treating arbitrary accounts as SPL mints", () => {
    expect(() => tokenProgramForOwner("11111111111111111111111111111111")).toThrow(/unsupported token program/i);
  });
});