// SIWS message construction and Ed25519 verification. No database, no RPC:
// the challenge store is exercised by the route's integration path only.

import { describe, expect, test } from "bun:test";
import {
  compileOffchainMessageV1Envelope,
  generateKeyPairSigner,
  getBase64Decoder,
  signBytes,
  type KeyPairSigner,
} from "@solana/kit";
import { buildSiwsMessage, verifySiwsSignature } from "@/lib/auth/wallet";

const ISSUED = new Date("2026-11-27T10:00:00.000Z");
const EXPIRES = new Date("2026-11-27T10:05:00.000Z");

function message(overrides: Partial<Parameters<typeof buildSiwsMessage>[0]> = {}) {
  return buildSiwsMessage({
    domain: "foundrysignal.example",
    address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    nonce: "8f3a1c9e5b2d4a6f7c0e1d2b3a4f5e6d",
    uri: "https://foundrysignal.example/auth",
    chainId: "mainnet",
    issuedAt: ISSUED,
    expirationTime: EXPIRES,
    ...overrides,
  });
}

async function sign(signer: KeyPairSigner, text: string): Promise<string> {
  const signature = await signBytes(signer.keyPair.privateKey, new TextEncoder().encode(text));
  return getBase64Decoder().decode(signature);
}

describe("buildSiwsMessage", () => {
  test("emits the SIWS field order and the exact statement", () => {
    const text = message();
    expect(text).toContain(
      "foundrysignal.example wants you to sign in with your Solana account:\n7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    );
    expect(text).toContain("\n\nURI: https://foundrysignal.example/auth\nVersion: 1\n");
    expect(text).toContain("Chain ID: mainnet\nNonce: 8f3a1c9e5b2d4a6f7c0e1d2b3a4f5e6d\n");
    expect(text).toContain("Issued At: 2026-11-27T10:00:00.000Z\n");
    expect(text).toContain("Expiration Time: 2026-11-27T10:05:00.000Z");
    expect(text).toContain("costs nothing and submits no transaction.");
  });

  test("rejects newline-bearing statements and malformed nonces", () => {
    expect(() => message({ statement: "line one\nline two" })).toThrow(/newlines/);
    expect(() => message({ nonce: "short" })).toThrow(/alphanumeric/);
    expect(() => message({ nonce: "not valid nonce!" })).toThrow(/alphanumeric/);
  });

  test("rejects a non-http(s) URI", () => {
    expect(() => message({ uri: "javascript:alert(1)" })).toThrow(/http/);
  });

  test("rejects an address that is not base58/32 bytes", () => {
    expect(() => message({ address: "not-an-address" })).toThrow(/Solana address/);
  });
});

describe("verifySiwsSignature", () => {
  test("accepts a signature over the exact server-built message", async () => {
    const signer = await generateKeyPairSigner();
    const text = message({ address: signer.address });
    const signature = await sign(signer, text);
    await expect(
      verifySiwsSignature({ address: signer.address, message: text, signature }),
    ).resolves.toBeUndefined();
  });

  test("rejects a signature over different bytes", async () => {
    const signer = await generateKeyPairSigner();
    const text = message({ address: signer.address });
    const signature = await sign(signer, `${text}\nattacker-added-line`);
    await expect(
      verifySiwsSignature({ address: signer.address, message: text, signature }),
    ).rejects.toThrow(/verification failed/);
  });

  test("rejects a signedMessage whose text differs from the challenge", async () => {
    const signer = await generateKeyPairSigner();
    const text = message({ address: signer.address });
    const signature = await sign(signer, text);
    const other = new TextEncoder().encode(`${text} `);
    await expect(
      verifySiwsSignature({
        address: signer.address,
        message: text,
        signature,
        signedMessage: getBase64Decoder().decode(other),
      }),
    ).rejects.toThrow(/does not match the challenge/);
  });

  test("rejects a signature from a different key", async () => {
    const signer = await generateKeyPairSigner();
    const attacker = await generateKeyPairSigner();
    const text = message({ address: signer.address });
    const signature = await sign(attacker, text);
    await expect(
      verifySiwsSignature({ address: signer.address, message: text, signature }),
    ).rejects.toThrow(/verification failed/);
  });

  test("accepts a version-1 offchain message envelope (hardware-wallet path)", async () => {
    const signer = await generateKeyPairSigner();
    const text = message({ address: signer.address });
    const envelope = compileOffchainMessageV1Envelope({
      version: 1,
      requiredSignatories: [{ address: signer.address }],
      content: text,
    });
    const signature = await signBytes(signer.keyPair.privateKey, envelope.content);
    await expect(
      verifySiwsSignature({
        address: signer.address,
        message: text,
        signature: getBase64Decoder().decode(signature),
        signedMessage: getBase64Decoder().decode(envelope.content),
      }),
    ).resolves.toBeUndefined();
  });

  test("rejects an offchain envelope whose content differs", async () => {
    const signer = await generateKeyPairSigner();
    const text = message({ address: signer.address });
    const envelope = compileOffchainMessageV1Envelope({
      version: 1,
      requiredSignatories: [{ address: signer.address }],
      content: `${text}\nattacker`,
    });
    const signature = await signBytes(signer.keyPair.privateKey, envelope.content);
    await expect(
      verifySiwsSignature({
        address: signer.address,
        message: text,
        signature: getBase64Decoder().decode(signature),
        signedMessage: getBase64Decoder().decode(envelope.content),
      }),
    ).rejects.toThrow(/Offchain message verification failed/);
  });
});
