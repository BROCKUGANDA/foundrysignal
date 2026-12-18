-- AlterTable
ALTER TABLE "OnchainAttestation" ADD COLUMN     "expiry" TIMESTAMP(3),
ADD COLUMN     "nonce" TEXT;
