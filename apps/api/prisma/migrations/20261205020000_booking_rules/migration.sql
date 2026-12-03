-- CreateEnum
CREATE TYPE "AdjustmentKind" AS ENUM ('CANCELLATION_FEE', 'CANCELLATION_CREDIT');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "carrierRisk" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "goodsTermsVersion" TEXT,
ADD COLUMN     "liabilityCapPaise" INTEGER;

-- AlterTable
ALTER TABLE "TripCharge" ADD COLUMN     "fileId" TEXT;

-- CreateTable
CREATE TABLE "AccountAdjustment" (
    "id" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "kind" "AdjustmentKind" NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "orderId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "note" TEXT,
    "appliedOrderId" TEXT,
    "appliedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccountAdjustment_orderId_idx" ON "AccountAdjustment"("orderId");

-- CreateIndex
CREATE INDEX "AccountAdjustment_partyId_appliedOrderId_idx" ON "AccountAdjustment"("partyId", "appliedOrderId");

-- AddForeignKey
ALTER TABLE "AccountAdjustment" ADD CONSTRAINT "AccountAdjustment_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "Party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountAdjustment" ADD CONSTRAINT "AccountAdjustment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountAdjustment" ADD CONSTRAINT "AccountAdjustment_appliedOrderId_fkey" FOREIGN KEY ("appliedOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

