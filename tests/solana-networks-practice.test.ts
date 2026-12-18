// Network isolation, practice instruction encoding, and attestation encoding.
// No RPC and no database.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AccountRole } from "@solana/kit";
import {
  allNetworkProfiles,
  explorerTxUrl,
  networkProfile,
  practiceNetworks,
} from "@/lib/solana/networks";
import {
  PRACTICE_MAX_LAMPORTS,
  assertPracticeTransferMatches,
  buildSystemTransferInstruction,
  compilePracticeTransferTransaction,
  preparePracticeTransfer,
} from "@/lib/solana/practice";
import {
  assertAttestationMatches,
  compileAttestationTransaction,
  deriveAttestationAddress,
  encodeAttestationPayload,
  normalizeDigest,
  sasDiscriminator,
  prepareAttestation,
} from "@/lib/solana/attestation";
import { decodeWireTransaction } from "@/lib/solana/wire";
import { prepareEvmAttestation } from "@/lib/evm/registry";

const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

const originalPracticeEnabled = process.env.SOLANA_PRACTICE_ENABLED;
const originalPracticeNetworks = process.env.SOLANA_PRACTICE_NETWORKS;

beforeAll(() => {
  process.env.SOLANA_PRACTICE_ENABLED = "true";
  process.env.SOLANA_PRACTICE_NETWORKS = "devnet,testnet";
});

afterAll(() => {
  if (originalPracticeEnabled === undefined) delete process.env.SOLANA_PRACTICE_ENABLED;
  else process.env.SOLANA_PRACTICE_ENABLED = originalPracticeEnabled;
  if (originalPracticeNetworks === undefined) delete process.env.SOLANA_PRACTICE_NETWORKS;
  else process.env.SOLANA_PRACTICE_NETWORKS = originalPracticeNetworks;
});

describe("network profiles", () => {
  test("mainnet is production and never listed as a practice network", () => {
    const profiles = allNetworkProfiles();
    const mainnet = profiles.find((profile) => profile.network === "mainnet-beta");
    expect(mainnet?.isProduction).toBe(true);
    expect(mainnet?.practiceEnabled).toBe(false);
    expect(practiceNetworks()).not.toContain("mainnet-beta");
  });

  test("each cluster uses its own RPC env name", () => {
    process.env.SOLANA_DEVNET_RPC_URL = "https://devnet.example.invalid";
    process.env.SOLANA_TESTNET_RPC_URL = "https://testnet.example.invalid";
    expect(networkProfile("devnet").rpcHost).toBe("devnet.example.invalid");
    expect(networkProfile("testnet").rpcHost).toBe("testnet.example.invalid");
    delete process.env.SOLANA_DEVNET_RPC_URL;
    delete process.env.SOLANA_TESTNET_RPC_URL;
  });

  test("explorer links carry the cluster query only off mainnet", () => {
    expect(explorerTxUrl("mainnet-beta", "sig")).toBe("https://explorer.solana.com/tx/sig");
    expect(explorerTxUrl("devnet", "sig")).toBe("https://explorer.solana.com/tx/sig?cluster=devnet");
    expect(explorerTxUrl("testnet", "sig")).toBe("https://explorer.solana.com/tx/sig?cluster=testnet");
  });
});

describe("practice isolation", () => {
  test("mainnet is rejected before any RPC call", async () => {
    await expect(
      preparePracticeTransfer({
        userId: "u",
        network: "mainnet-beta",
        wallet: WALLET,
        lamports: 1n,
      }),
    ).rejects.toThrow(/devnet and testnet only/);
  });

  test("an amount above the cap is rejected before any RPC call", async () => {
    await expect(
      preparePracticeTransfer({
        userId: "u",
        network: "devnet",
        wallet: WALLET,
        lamports: PRACTICE_MAX_LAMPORTS + 1n,
      }),
    ).rejects.toThrow(/between 1 and/);
  });

  test("system transfer instruction encodes tag 2 and the lamport amount", () => {
    const instruction = buildSystemTransferInstruction(WALLET, WALLET, 1_234_567n);
    const data = instruction.data;
    expect(data).toHaveLength(12);
    expect(new DataView(data.buffer).getUint32(0, true)).toBe(2);
    expect(new DataView(data.buffer).getBigUint64(4, true)).toBe(1_234_567n);
    expect(instruction.accounts).toHaveLength(2);
    expect(instruction.accounts[0].role).toBe(AccountRole.WRITABLE_SIGNER);
    expect(instruction.accounts[1].role).toBe(AccountRole.WRITABLE);
    expect(String(instruction.programAddress)).toBe("11111111111111111111111111111111");
  });
});

describe("attestation encoding", () => {
  const digest = `0x${"ab".repeat(32)}`;

  test("normalizes digests and rejects malformed ones", () => {
    expect(normalizeDigest(`${"AB".repeat(32)}`)).toBe(digest);
    expect(() => normalizeDigest("0x1234")).toThrow(/32-byte hex/);
  });

  test("SAS discriminator is the IDL's single u8", () => {
    expect(Array.from(sasDiscriminator("createAttestation"))).toEqual([6]);
    expect(Array.from(sasDiscriminator("createCredential"))).toEqual([0]);
  });

  test("attestation payload is digest + kind + uri hash", () => {
    const uriHash = `0x${"cd".repeat(32)}`;
    const data = encodeAttestationPayload(digest, 2, uriHash);
    expect(data).toHaveLength(32 + 1 + 32);
    expect(Array.from(data.slice(0, 32))).toEqual(Array.from(Buffer.from(digest.slice(2), "hex")));
    expect(data[32]).toBe(2);
    expect(Array.from(data.slice(33))).toEqual(Array.from(Buffer.from(uriHash.slice(2), "hex")));
  });

  test("an unconfigured attestation service fails closed before any RPC", async () => {
    const previous = { credential: process.env.SAS_CREDENTIAL, schema: process.env.SAS_SCHEMA };
    delete process.env.SAS_CREDENTIAL;
    delete process.env.SAS_SCHEMA;
    try {
      await expect(
        prepareAttestation({ userId: "u", wallet: WALLET, digest, kind: 1 }),
      ).rejects.toThrow(/not configured/);
    } finally {
      if (previous.credential !== undefined) process.env.SAS_CREDENTIAL = previous.credential;
      if (previous.schema !== undefined) process.env.SAS_SCHEMA = previous.schema;
    }
  });

  test("an unconfigured EVM registry fails closed before any RPC", async () => {
    const previous = {
      rpc: process.env.EVM_RPC_URL,
      chain: process.env.EVM_CHAIN_ID,
      contract: process.env.EVM_EVIDENCE_REGISTRY_ADDRESS,
    };
    delete process.env.EVM_RPC_URL;
    delete process.env.EVM_CHAIN_ID;
    delete process.env.EVM_EVIDENCE_REGISTRY_ADDRESS;
    try {
      await expect(
        prepareEvmAttestation({
          userId: "u",
          wallet: "0x0000000000000000000000000000000000000001",
          digest,
          kind: 1,
        }),
      ).rejects.toThrow(/not configured/);
    } finally {
      if (previous.rpc !== undefined) process.env.EVM_RPC_URL = previous.rpc;
      if (previous.chain !== undefined) process.env.EVM_CHAIN_ID = previous.chain;
      if (previous.contract !== undefined) process.env.EVM_EVIDENCE_REGISTRY_ADDRESS = previous.contract;
    }
  });
});

describe("signed transaction binding", () => {
  const DESTINATION = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const LIFETIME = {
    blockhash: "11111111111111111111111111111111",
    lastValidBlockHeight: 1n,
  } as unknown as Parameters<typeof compilePracticeTransferTransaction>[0]["lifetime"];

  test("practice transfer must match the prepared source, destination and amount", () => {
    const wire = compilePracticeTransferTransaction({
      wallet: WALLET,
      destination: DESTINATION,
      lamports: 50_000n,
      lifetime: LIFETIME,
    });
    expect(() =>
      assertPracticeTransferMatches(wire, { wallet: WALLET, destination: DESTINATION, lamports: 50_000n }),
    ).not.toThrow();
    expect(() =>
      assertPracticeTransferMatches(wire, { wallet: WALLET, destination: DESTINATION, lamports: 50_001n }),
    ).toThrow(/amount/);
    expect(() =>
      assertPracticeTransferMatches(wire, { wallet: WALLET, destination: WALLET, lamports: 50_000n }),
    ).toThrow(/source and destination/);
  });

  test("attestation must match the prepared program, account and payload", async () => {
    const digest = `0x${"ab".repeat(32)}`;
    const uriHash = `0x${"cd".repeat(32)}`;
    const programId = DESTINATION;
    const credential = WALLET;
    const schema = DESTINATION;
    const nonce = "11".repeat(32);
    const expiry = new Date(Date.now() + 86_400_000);
    const attestationAddress = await deriveAttestationAddress(programId, credential, schema, nonce);
    const wire = compileAttestationTransaction({
      wallet: WALLET,
      programId,
      credential,
      schema,
      attestationAddress,
      nonce,
      digest,
      kind: 1,
      uriHash,
      expiry: BigInt(Math.floor(expiry.getTime() / 1000)),
      lifetime: LIFETIME,
    });
    const prepared = { wallet: WALLET, programId, attestationAddress, nonce, digest, kind: 1, uriHash, expiry };
    expect(() => assertAttestationMatches(wire, prepared)).not.toThrow();
    expect(() => assertAttestationMatches(wire, { ...prepared, kind: 2 })).toThrow(/nonce, payload and expiry/);
    // An address that is not among the instruction's accounts fails the binding.
    expect(() =>
      assertAttestationMatches(wire, { ...prepared, attestationAddress: "So11111111111111111111111111111111111111112" }),
    ).toThrow(/attestation account/);
  });

  test("malformed wire bytes are rejected before any RPC", () => {
    const notATransaction = Buffer.from("this is not a solana transaction").toString("base64");
    expect(() => decodeWireTransaction(notATransaction)).toThrow(/valid Solana wire transaction/);
  });
});
