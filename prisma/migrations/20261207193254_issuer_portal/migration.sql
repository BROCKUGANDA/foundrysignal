-- CreateTable
CREATE TABLE "IssuerApplication" (
    "id" TEXT NOT NULL,
    "ventureId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT,
    "justification" TEXT NOT NULL,
    "proofUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewerId" TEXT,
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IssuerApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IssuerSubmission" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "fieldsJson" TEXT NOT NULL,
    "message" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'PROFILE_UPDATE',
    "disputeId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewerId" TEXT,
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IssuerSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IssuerApplication_status_idx" ON "IssuerApplication"("status");

-- CreateIndex
CREATE INDEX "IssuerApplication_userId_idx" ON "IssuerApplication"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "IssuerApplication_ventureId_userId_key" ON "IssuerApplication"("ventureId", "userId");

-- CreateIndex
CREATE INDEX "IssuerSubmission_applicationId_status_idx" ON "IssuerSubmission"("applicationId", "status");

-- AddForeignKey
ALTER TABLE "IssuerSubmission" ADD CONSTRAINT "IssuerSubmission_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "IssuerApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
