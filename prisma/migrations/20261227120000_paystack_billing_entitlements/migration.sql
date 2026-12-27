-- DropIndex
DROP INDEX "JobRecord_status_runAt_idx";

-- AlterTable
ALTER TABLE "ApiKey" DROP COLUMN "monthlyQuota";

-- AlterTable
ALTER TABLE "AuditEvent" ADD COLUMN     "workspaceId" TEXT;

-- AlterTable
ALTER TABLE "JobRecord" ADD COLUMN     "priority" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Plan" ADD COLUMN     "paystackPlanCode" TEXT,
ADD COLUMN     "supportTier" TEXT NOT NULL DEFAULT 'STANDARD';

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "providerCustomerId" TEXT,
ADD COLUMN     "providerCustomerRef" TEXT;

-- AlterTable
ALTER TABLE "Venture" ADD COLUMN     "workspaceId" TEXT;

-- Backfill venture ownership from the creator's earliest workspace membership.
UPDATE "Venture" v
SET "workspaceId" = (
  SELECT m."workspaceId"
  FROM "Membership" m
  WHERE m."userId" = v."createdById"
  ORDER BY m."createdAt" ASC
  LIMIT 1
)
WHERE v."workspaceId" IS NULL AND v."createdById" IS NOT NULL;

-- CreateTable
CREATE TABLE "BillingCheckout" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "planCode" TEXT NOT NULL,
    "amountSubunit" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "provider" TEXT NOT NULL DEFAULT 'paystack',
    "providerRef" TEXT,
    "authorizationUrl" TEXT,
    "failureReason" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingCheckout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillingPayment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "checkoutId" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'paystack',
    "providerRef" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "planCode" TEXT NOT NULL,
    "amountSubunit" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" TEXT NOT NULL DEFAULT 'SUCCEEDED',
    "channel" TEXT,
    "receiptNumber" TEXT,
    "paidAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingPayment_pkey" PRIMARY KEY ("id")
);

-- Preserve confirmed USDC payment history before dropping the legacy intent table.
INSERT INTO "BillingPayment" (
  "id", "workspaceId", "provider", "providerRef", "reference", "planCode",
  "amountSubunit", "currency", "status", "paidAt", "createdAt", "updatedAt"
)
SELECT
  "id", "workspaceId", 'usdc', 'usdc:' || "memo", "memo", "planCode",
  "amountBaseUnits", 'USD', 'SUCCEEDED', COALESCE("confirmedAt", "createdAt"),
  "createdAt", COALESCE("confirmedAt", "createdAt")
FROM "CryptoPaymentIntent"
WHERE "status" = 'CONFIRMED';

-- DropTable
DROP TABLE "CryptoPaymentIntent";

-- Existing Enterprise plan uses the dedicated support tier.
UPDATE "Plan" SET "supportTier" = 'DEDICATED' WHERE "code" = 'ENTERPRISE';

-- CreateIndex
CREATE UNIQUE INDEX "BillingCheckout_reference_key" ON "BillingCheckout"("reference");

-- CreateIndex
CREATE INDEX "BillingCheckout_workspaceId_createdAt_idx" ON "BillingCheckout"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "BillingCheckout_status_createdAt_idx" ON "BillingCheckout"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BillingPayment_checkoutId_key" ON "BillingPayment"("checkoutId");

-- CreateIndex
CREATE UNIQUE INDEX "BillingPayment_providerRef_key" ON "BillingPayment"("providerRef");

-- CreateIndex
CREATE INDEX "BillingPayment_workspaceId_paidAt_idx" ON "BillingPayment"("workspaceId", "paidAt");

-- CreateIndex
CREATE INDEX "BillingPayment_status_idx" ON "BillingPayment"("status");

-- CreateIndex
CREATE INDEX "AuditEvent_workspaceId_createdAt_idx" ON "AuditEvent"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "JobRecord_status_priority_runAt_idx" ON "JobRecord"("status", "priority", "runAt");

-- CreateIndex
CREATE UNIQUE INDEX "Plan_paystackPlanCode_key" ON "Plan"("paystackPlanCode");

-- AddForeignKey
ALTER TABLE "Venture" ADD CONSTRAINT "Venture_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;
