-- AlterTable
ALTER TABLE "OnchainAttestation" ADD COLUMN     "blockhash" TEXT,
ADD COLUMN     "lastValidBlockHeight" BIGINT;

-- AlterTable
ALTER TABLE "TransactionRecord" ADD COLUMN     "feeBps" INTEGER;
