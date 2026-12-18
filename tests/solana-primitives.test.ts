// Solana integration primitives: Token-2022 TLV extension decoding and the
// post-audit confirmation semantics (timeout is UNCERTAIN, never FAILED).
import { describe, test, expect } from "bun:test";
import { parseMintExtensions, SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "@/lib/providers/solana";
import { signWebhook, verifyWebhookSignature } from "@/lib/domain/webhooks/service";

/** Builds an 82-byte base mint followed by account-type byte 1 + TLV entries. */
function mintWithExtensions(entries: Array<{ type: number; data: Uint8Array }>): Uint8Array {
  const base = new Uint8Array(82);
  const parts: number[] = [1]; // account type: Mint
  for (const { type, data } of entries) {
    parts.push(type & 0xff, (type >> 8) & 0xff, data.length & 0xff, (data.length >> 8) & 0xff, ...data);
  }
  return Uint8Array.from([...base, ...parts]);
}

describe("Token-2022 extension decoding", () => {
  test("classic SPL mint (no TLV region) has no extensions", () => {
    expect(parseMintExtensions(new Uint8Array(82))).toEqual([]);
  });

  test("decodes known extensions, an unknown one, and stops at padding", () => {
    const bytes = mintWithExtensions([
      { type: 1, data: new Uint8Array(108) }, // TransferFeeConfig
      { type: 11, data: new Uint8Array(32) }, // PermanentDelegate
      { type: 7, data: new Uint8Array(64) }, // TransferHook
      { type: 999, data: new Uint8Array(8) }, // unknown → EXTENSION_999
      { type: 0, data: new Uint8Array(0) }, // padding terminator
      { type: 25, data: new Uint8Array(4) }, // after terminator: ignored
    ]);
    expect(parseMintExtensions(bytes)).toEqual([
      "TRANSFER_FEE_CONFIG",
      "PERMANENT_DELEGATE",
      "TRANSFER_HOOK",
      "EXTENSION_999",
    ]);
  });

  test("a truncated TLV entry does not overrun the buffer", () => {
    const bytes = mintWithExtensions([{ type: 1, data: new Uint8Array(4) }]);
    const truncated = bytes.slice(0, bytes.length - 2);
    expect(() => parseMintExtensions(truncated)).not.toThrow();
    expect(parseMintExtensions(truncated)).toEqual([]);
  });

  test("canonical program ids are distinct and exact", () => {
    expect(SPL_TOKEN_PROGRAM).toBe("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    expect(TOKEN_2022_PROGRAM).toBe("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
    expect(SPL_TOKEN_PROGRAM).not.toBe(TOKEN_2022_PROGRAM);
  });
});

describe("webhook signature round-trip (shared with delivery)", () => {
  test("a signed body verifies and a re-signed one with another timestamp differs", () => {
    const body = '{"kind":"venture.created"}';
    const header = signWebhook("whsec_x", body);
    expect(verifyWebhookSignature("whsec_x", body, header)).toBe(true);
    const later = signWebhook("whsec_x", body, Math.floor(Date.now() / 1000) - 1);
    expect(later).not.toBe(header);
  });
});
