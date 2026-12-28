-- Track cumulative refunded amount per billing payment so partial refunds are
-- not lost and full-refund detection is exact.
ALTER TABLE "BillingPayment"
  ADD COLUMN IF NOT EXISTS "refundedAmountSubunit" INTEGER NOT NULL DEFAULT 0;
