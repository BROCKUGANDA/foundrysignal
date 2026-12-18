CREATE TABLE "ChainAsset" (
    "id" TEXT NOT NULL,
    "namespace" TEXT NOT NULL,
    "chainReference" TEXT,
    "canonicalAddress" TEXT NOT NULL,
    "standard" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "identityStatus" TEXT NOT NULL DEFAULT 'QUALIFIED',
    "legacyTokenAssetId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChainAsset_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "VentureChainAsset" (
    "id" TEXT NOT NULL,
    "ventureId" TEXT NOT NULL,
    "chainAssetId" TEXT NOT NULL,
    "associationStatus" TEXT NOT NULL DEFAULT 'CLAIMED',
    "associationEvidenceId" TEXT,
    "activeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    CONSTRAINT "VentureChainAsset_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ChainAssetObservation" (
    "id" TEXT NOT NULL,
    "observationKey" TEXT NOT NULL,
    "chainAssetId" TEXT NOT NULL,
    "evidenceSourceId" TEXT,
    "kind" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "sourceIdentifier" TEXT,
    "adapterVersion" TEXT NOT NULL,
    "schemaVersion" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "slot" BIGINT,
    "blockNumber" BIGINT,
    "blockHash" TEXT,
    "collectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "providerLimitations" TEXT,
    CONSTRAINT "ChainAssetObservation_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "OnchainObservation" ADD COLUMN "chainAssetId" TEXT;
ALTER TABLE "MarketSnapshot" ADD COLUMN "chainAssetId" TEXT;

-- Historical TokenAsset rows have no recorded Solana cluster. Preserve their identity
-- and observations without guessing Mainnet/Devnet or rewriting stored payloads.
INSERT INTO "ChainAsset" ("id", "namespace", "chainReference", "canonicalAddress", "standard", "identityStatus", "legacyTokenAssetId", "createdAt")
SELECT 'legacy_chain_asset_' || asset."id", 'solana', NULL, asset."mint", 'SPL_TOKEN', 'LEGACY_UNQUALIFIED', asset."id", asset."createdAt"
FROM "TokenAsset" AS asset;

INSERT INTO "VentureChainAsset" ("id", "ventureId", "chainAssetId", "associationStatus", "activeKey", "createdAt")
SELECT 'legacy_venture_chain_asset_' || asset."id", asset."ventureId", chain_asset."id", 'LEGACY_UNQUALIFIED', asset."ventureId" || ':' || chain_asset."id", asset."createdAt"
FROM "TokenAsset" AS asset
JOIN "ChainAsset" AS chain_asset ON chain_asset."legacyTokenAssetId" = asset."id";

UPDATE "OnchainObservation" AS observation
SET "chainAssetId" = chain_asset."id"
FROM "ChainAsset" AS chain_asset
WHERE observation."tokenAssetId" = chain_asset."legacyTokenAssetId";

UPDATE "MarketSnapshot" AS snapshot
SET "chainAssetId" = chain_asset."id"
FROM "ChainAsset" AS chain_asset
WHERE snapshot."tokenAssetId" = chain_asset."legacyTokenAssetId";

CREATE UNIQUE INDEX "ChainAsset_namespace_chainReference_canonicalAddress_key"
    ON "ChainAsset"("namespace", "chainReference", "canonicalAddress");
CREATE UNIQUE INDEX "ChainAsset_legacyTokenAssetId_key" ON "ChainAsset"("legacyTokenAssetId");
CREATE INDEX "ChainAsset_namespace_chainReference_idx" ON "ChainAsset"("namespace", "chainReference");
CREATE UNIQUE INDEX "VentureChainAsset_activeKey_key" ON "VentureChainAsset"("activeKey");
CREATE INDEX "VentureChainAsset_ventureId_chainAssetId_endedAt_idx" ON "VentureChainAsset"("ventureId", "chainAssetId", "endedAt");
CREATE UNIQUE INDEX "VentureChainAsset_associationEvidenceId_key" ON "VentureChainAsset"("associationEvidenceId");
CREATE INDEX "VentureChainAsset_ventureId_associationStatus_idx" ON "VentureChainAsset"("ventureId", "associationStatus");
CREATE INDEX "VentureChainAsset_chainAssetId_createdAt_idx" ON "VentureChainAsset"("chainAssetId", "createdAt");
CREATE UNIQUE INDEX "ChainAssetObservation_evidenceSourceId_key" ON "ChainAssetObservation"("evidenceSourceId");
CREATE UNIQUE INDEX "ChainAssetObservation_observationKey_key" ON "ChainAssetObservation"("observationKey");
CREATE INDEX "ChainAssetObservation_chainAssetId_observedAt_idx" ON "ChainAssetObservation"("chainAssetId", "observedAt");
CREATE INDEX "ChainAssetObservation_provider_collectedAt_idx" ON "ChainAssetObservation"("provider", "collectedAt");
CREATE INDEX "OnchainObservation_chainAssetId_idx" ON "OnchainObservation"("chainAssetId");

ALTER TABLE "ChainAsset" ADD CONSTRAINT "ChainAsset_legacyTokenAssetId_fkey"
    FOREIGN KEY ("legacyTokenAssetId") REFERENCES "TokenAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "VentureChainAsset" ADD CONSTRAINT "VentureChainAsset_ventureId_fkey"
    FOREIGN KEY ("ventureId") REFERENCES "Venture"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VentureChainAsset" ADD CONSTRAINT "VentureChainAsset_chainAssetId_fkey"
    FOREIGN KEY ("chainAssetId") REFERENCES "ChainAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VentureChainAsset" ADD CONSTRAINT "VentureChainAsset_associationEvidenceId_fkey"
    FOREIGN KEY ("associationEvidenceId") REFERENCES "EvidenceSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ChainAssetObservation" ADD CONSTRAINT "ChainAssetObservation_chainAssetId_fkey"
    FOREIGN KEY ("chainAssetId") REFERENCES "ChainAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChainAssetObservation" ADD CONSTRAINT "ChainAssetObservation_evidenceSourceId_fkey"
    FOREIGN KEY ("evidenceSourceId") REFERENCES "EvidenceSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OnchainObservation" ADD CONSTRAINT "OnchainObservation_chainAssetId_fkey"
    FOREIGN KEY ("chainAssetId") REFERENCES "ChainAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "MarketSnapshot" ADD CONSTRAINT "MarketSnapshot_chainAssetId_fkey"
    FOREIGN KEY ("chainAssetId") REFERENCES "ChainAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;