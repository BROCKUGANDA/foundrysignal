import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { rankSemantically, semanticTokens } from "@/lib/domain/research/retrieval";
import {
  createShareToken,
  hashShareToken,
  shareIsActive,
  toPublicReportPayload,
} from "@/lib/domain/research/report-share";
import {
  assertCloseAttestationMatches,
  compileCloseAttestationTransaction,
  encodeCloseAttestationData,
  submitAttestationRevocation,
} from "@/lib/solana/attestation";
import { decodeWireTransaction } from "@/lib/solana/wire";
import { generateKeyPairSigner, getBase64Decoder, getBase64Encoder, getTransactionDecoder, getTransactionEncoder, signBytes } from "@solana/kit";

describe("semantic evidence retrieval", () => {
  test("normalizes tokens and expands domain concepts", () => {
    const tokens = semanticTokens("What has the founder shipped and raised?");
    expect(tokens).toContain("founder");
    expect(tokens).toContain("shipped");
  });

  test("ranks evidence about the asked topic above unrelated evidence", () => {
    const candidates = [
      { id: "token", content: "Token supply, vesting schedule and airdrop allocation for holders." },
      { id: "security", content: "Independent security audit found no critical vulnerabilities after a bug bounty." },
      { id: "github", content: "GitHub commits and developer contributors increased this month." },
    ];
    const ranked = rankSemantically("Has the product been security audited?", candidates, 2);
    expect(ranked[0].item.id).toBe("security");
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
  });

  test("falls back to original order when nothing matches", () => {
    const candidates = [
      { id: "a", content: "alpha" },
      { id: "b", content: "beta" },
    ];
    const ranked = rankSemantically("zzzz qqqq", candidates, 2);
    expect(ranked.map((r) => r.item.id)).toEqual(["a", "b"]);
  });
});

describe("public report shares", () => {
  test("hashes raw tokens and never exposes internal evidence ids", () => {
    const { token, tokenHash } = createShareToken();
    expect(token.length).toBeGreaterThan(20);
    expect(hashShareToken(token)).toBe(tokenHash);
    expect(tokenHash).not.toContain(token);
    const payload = toPublicReportPayload({
      title: "Report",
      validationStatus: "VALID",
      validationIssues: [],
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      venture: { name: "V", slug: "v" },
      sections: [{ id: "overview", heading: "Overview", body: "Grounded [E1]" }],
      citations: { E1: { evidenceId: "internal-evidence-id", provider: "GITHUB", url: "https://x", collectedAt: "2026-01-01T00:00:00.000Z", verification: "SOURCE_CONFIRMED" } },
    });
    expect(payload.citations[0].id).toBe("E1");
    expect(JSON.stringify(payload)).not.toContain("internal-evidence-id");
  });

  test("share activity respects revocation, expiry and clock", () => {
    const now = new Date("2026-01-10T00:00:00.000Z");
    expect(shareIsActive({ revokedAt: null, expiresAt: null }, now)).toBe(true);
    expect(shareIsActive({ revokedAt: now, expiresAt: null }, now)).toBe(false);
    expect(shareIsActive({ revokedAt: null, expiresAt: new Date(now.getTime() - 1) }, now)).toBe(false);
    expect(shareIsActive({ revokedAt: null, expiresAt: new Date(now.getTime() + 1) }, now)).toBe(true);
  });
});

const VALID_WALLET = "11111111111111111111111111111111";
const VALID_CREDENTIAL = "So11111111111111111111111111111111111111112";
const VALID_SCHEMA = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const VALID_PROGRAM = "22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG";
const VALID_ATTESTATION = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

describe("attestation revocation", () => {
  afterAll(async () => {
    delete process.env.SOLANA_ATTESTATION_NETWORK;
    delete process.env.SAS_CREDENTIAL;
    delete process.env.SAS_SCHEMA;
    await db.$disconnect();
  });

  test("closeAttestation instruction has discriminator 7 and exact account order", () => {
    expect(Array.from(encodeCloseAttestationData())).toEqual([7]);
    const tx = compileCloseAttestationTransaction({
      wallet: VALID_WALLET,
      programId: VALID_PROGRAM,
      credential: VALID_CREDENTIAL,
      attestationAddress: VALID_ATTESTATION,
      lifetime: { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 1n },
    });
    const decoded = decodeWireTransaction(tx);
    expect(decoded.feePayer).toBe(VALID_WALLET);
    expect(decoded.instructions).toHaveLength(1);
    expect(decoded.instructions[0].program).toBe(VALID_PROGRAM);
    expect(decoded.instructions[0].accounts).toEqual([
      VALID_WALLET,
      VALID_WALLET,
      VALID_CREDENTIAL,
      VALID_ATTESTATION,
      "DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g",
      "11111111111111111111111111111111",
      VALID_PROGRAM,
    ]);
    expect(Array.from(decoded.instructions[0].data)).toEqual([7]);
    expect(() => assertCloseAttestationMatches(tx, {
      wallet: VALID_WALLET,
      programId: VALID_PROGRAM,
      attestationAddress: VALID_ATTESTATION,
      credential: VALID_CREDENTIAL,
    })).not.toThrow();
  });

  test("rejects a forged revocation transaction", () => {
    const tx = compileCloseAttestationTransaction({
      wallet: VALID_WALLET,
      programId: VALID_PROGRAM,
      credential: VALID_CREDENTIAL,
      attestationAddress: VALID_ATTESTATION,
      lifetime: { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 1n },
    });
    expect(() => assertCloseAttestationMatches(tx, {
      wallet: "So11111111111111111111111111111111111111112",
      programId: VALID_PROGRAM,
      attestationAddress: VALID_ATTESTATION,
      credential: VALID_CREDENTIAL,
    })).toThrow();
  });

  test("submits and confirms a prepared revocation, marking the attestation REVOKED", async () => {
    process.env.SOLANA_ATTESTATION_NETWORK = "devnet";
    process.env.SAS_CREDENTIAL = VALID_CREDENTIAL;
    process.env.SAS_SCHEMA = VALID_SCHEMA;
    const suffix = randomBytes(5).toString("hex");
    const signer = await generateKeyPairSigner();
    const user = await db.user.create({
      data: { email: `revoke-${suffix}@example.com`, emailHash: `revoke-${suffix}`, passwordHash: "x" },
    });
    const row = await db.onchainAttestation.create({
      data: {
        userId: user.id,
        chain: "SOLANA",
        network: "devnet",
        programId: VALID_PROGRAM,
        wallet: signer.address,
        digest: `0x${"a".repeat(64)}`,
        kind: 0,
        uriHash: `0x${"0".repeat(64)}`,
        attestationAddress: VALID_ATTESTATION,
        status: "CONFIRMED",
        revocationStatus: "PREPARED",
      },
    });
    const unsigned = compileCloseAttestationTransaction({
      wallet: signer.address,
      programId: VALID_PROGRAM,
      credential: VALID_CREDENTIAL,
      attestationAddress: VALID_ATTESTATION,
      lifetime: { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 1n },
    });
    const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(unsigned));
    const signature = await signBytes(signer.keyPair.privateKey, decoded.messageBytes);
    const signedTx = getBase64Decoder().decode(
      getTransactionEncoder().encode({ ...decoded, signatures: { ...decoded.signatures, [signer.address]: signature } }),
    );
    const result = await submitAttestationRevocation(
      { userId: user.id, id: row.id, signedTransaction: signedTx },
      {
        sendTransaction: async () => "sig-revoke",
        confirm: async () => ({ status: "CONFIRMED", error: null }),
      },
    );
    expect(result.status).toBe("CONFIRMED");
    const updated = await db.onchainAttestation.findUniqueOrThrow({ where: { id: row.id } });
    expect(updated.status).toBe("REVOKED");
    expect(updated.revocationStatus).toBe("CONFIRMED");
    expect(updated.revocationSignature).toBeTruthy();
    expect(updated.revokedAt).toBeTruthy();
    await db.user.delete({ where: { id: user.id } });
  });
});
