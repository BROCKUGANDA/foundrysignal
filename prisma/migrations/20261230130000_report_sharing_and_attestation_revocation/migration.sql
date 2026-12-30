-- Public, revocable share links for research reports.
CREATE TABLE "ResearchReportShare" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdById" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "lastViewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ResearchReportShare_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ResearchReportShare_tokenHash_key" ON "ResearchReportShare"("tokenHash");
CREATE INDEX "ResearchReportShare_reportId_revokedAt_idx" ON "ResearchReportShare"("reportId", "revokedAt");
CREATE INDEX "ResearchReportShare_workspaceId_idx" ON "ResearchReportShare"("workspaceId");
ALTER TABLE "ResearchReportShare" ADD CONSTRAINT "ResearchReportShare_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "ResearchReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Revocation (SAS closeAttestation) tracking for onchain attestations.
ALTER TABLE "OnchainAttestation"
  ADD COLUMN IF NOT EXISTS "revocationStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "revocationSignature" TEXT,
  ADD COLUMN IF NOT EXISTS "revocationBlockhash" TEXT,
  ADD COLUMN IF NOT EXISTS "revocationLastValidBlockHeight" BIGINT,
  ADD COLUMN IF NOT EXISTS "revocationError" TEXT,
  ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3);
