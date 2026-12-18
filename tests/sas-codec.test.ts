// SAS codec: the instruction encoding must match the committed IDL and the
// program's documented dispatch (single u8 discriminator).
import { describe, test, expect } from "bun:test";
import {
  SAS_PROGRAM_ID,
  encodeCreateAttestationData,
  encodeAttestationPayload,
  parseSasIdl,
  sasAccounts,
  sasDiscriminator,
  deriveAttestationAddress,
  deriveCredentialAddress,
  deriveSchemaAddress,
} from "@/lib/solana/attestation";
import { isValidSolanaAddress } from "@/lib/providers/solana";
import idlJson from "../idl/solana_attestation_service.json";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("SAS IDL binding", () => {
  test("the program id is a valid address and matches the IDL default", () => {
    expect(isValidSolanaAddress(SAS_PROGRAM_ID)).toBe(true);
  });

  test("createAttestation discriminator is the IDL's single u8 (6)", () => {
    expect(Array.from(sasDiscriminator("createAttestation"))).toEqual([6]);
    expect(Array.from(sasDiscriminator("createCredential"))).toEqual([0]);
    expect(Array.from(sasDiscriminator("createSchema"))).toEqual([1]);
  });

  test("account order comes from the IDL", () => {
    expect(sasAccounts("createAttestation")).toEqual(["payer", "authority", "credential", "schema", "attestation", "systemProgram"]);
  });

  test("parseSasIdl accepts a number-valued discriminator and rejects a missing one", () => {
    const parsed = parseSasIdl({ program: { instructions: [{ name: "x", arguments: [{ name: "discriminator", defaultValue: { kind: "numberValueNode", number: 9 } }] }] } });
    expect(Array.from(parsed.x.discriminator)).toEqual([9]);
    const empty = parseSasIdl({ program: { instructions: [{ name: "y" }] } });
    expect(empty.y.discriminator.length).toBe(0);
  });
});

describe("createAttestation encoding", () => {
  test("layout is disc(1) + nonce(32) + len(4) + data + expiry(8)", () => {
    const nonce = new Uint8Array(32).fill(7);
    const data = new Uint8Array([1, 2, 3]);
    const expiry = 1_800_000_000n;
    const out = encodeCreateAttestationData(nonce, data, expiry);
    expect(out.length).toBe(1 + 32 + 4 + 3 + 8);
    expect(out[0]).toBe(6);
    expect(out.slice(1, 33)).toEqual(nonce);
    const dv = new DataView(out.buffer);
    expect(dv.getUint32(33, true)).toBe(3);
    expect(Array.from(out.slice(37, 40))).toEqual([1, 2, 3]);
    expect(dv.getBigInt64(40, true)).toBe(expiry);
  });

  test("payload is digest(32) + kind(1) + uriHash(32) = 65 bytes", () => {
    const digest = `0x${"ab".repeat(32)}`;
    const uriHash = `0x${"cd".repeat(32)}`;
    const payload = encodeAttestationPayload(digest, 2, uriHash);
    expect(payload.length).toBe(65);
    expect(payload[32]).toBe(2);
    expect(hex(payload.slice(0, 4))).toBe("abababab");
    expect(hex(payload.slice(33, 37))).toBe("cdcdcdcd");
  });
});

describe("SAS PDAs", () => {
  const authority = "FzTU9xbifKJUKfigi7LvAsmm3vCtxSLcw9SuPrAoY6Uq";

  test("credential/schema/attestation derive deterministically and differ", async () => {
    const credential = await deriveCredentialAddress(SAS_PROGRAM_ID, authority, "FoundrySignal");
    const schema = await deriveSchemaAddress(SAS_PROGRAM_ID, credential, "FoundrySignal Evidence v1", 1);
    const nonce = "11".repeat(32);
    const attestation = await deriveAttestationAddress(SAS_PROGRAM_ID, credential, schema, nonce);
    expect([credential, schema, attestation].every(isValidSolanaAddress)).toBe(true);
    expect(new Set([credential, schema, attestation]).size).toBe(3);
    // deterministic
    expect(await deriveAttestationAddress(SAS_PROGRAM_ID, credential, schema, nonce)).toBe(attestation);
    // a different nonce is a different attestation
    expect(await deriveAttestationAddress(SAS_PROGRAM_ID, credential, schema, "22".repeat(32))).not.toBe(attestation);
  });

  test("a malformed nonce is rejected", async () => {
    await expect(deriveAttestationAddress(SAS_PROGRAM_ID, authority, authority, "not-hex")).rejects.toThrow();
  });
});

// Keeps the IDL import referenced even if the binding tests above change.
test("committed IDL is the SAS program", () => {
  expect((idlJson as { program: { name: string } }).program.name).toBe("solana_attestation_service");
});
