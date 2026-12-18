-- Practice transfers on devnet/testnet and attestation intents for the
-- Solana/EVM registries. Neither table holds signing material.
CREATE TABLE "PracticeTransaction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "lamports" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREPARED',
    "signature" TEXT,
    "blockhash" TEXT NOT NULL,
    "lastValidBlockHeight" BIGINT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PracticeTransaction_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OnchainAttestation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chain" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "programId" TEXT,
    "wallet" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "kind" INTEGER NOT NULL,
    "uriHash" TEXT NOT NULL,
    "attestationAddress" TEXT,
    "signature" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PREPARED',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnchainAttestation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PracticeTransaction_userId_createdAt_idx" ON "PracticeTransaction"("userId", "createdAt");
CREATE INDEX "PracticeTransaction_signature_idx" ON "PracticeTransaction"("signature");
CREATE INDEX "OnchainAttestation_userId_createdAt_idx" ON "OnchainAttestation"("userId", "createdAt");
CREATE INDEX "OnchainAttestation_digest_idx" ON "OnchainAttestation"("digest");

ALTER TABLE "PracticeTransaction" ADD CONSTRAINT "PracticeTransaction_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OnchainAttestation" ADD CONSTRAINT "OnchainAttestation_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
