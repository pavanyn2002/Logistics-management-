-- CreateEnum
CREATE TYPE "OrderPaymentMode" AS ENUM ('CREDIT', 'CASH');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'CUSTOMER';

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "paymentMode" "OrderPaymentMode" NOT NULL DEFAULT 'CREDIT';

-- AlterTable
ALTER TABLE "Settlement" ADD COLUMN     "cashNettedPaise" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "CashCollection" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "outstandingPaise" INTEGER NOT NULL,
    "collectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" TEXT NOT NULL,

    CONSTRAINT "CashCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashDeposit" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "mode" "PaymentMode" NOT NULL,
    "reference" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashDeposit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CashCollection_tripId_key" ON "CashCollection"("tripId");

-- CreateIndex
CREATE INDEX "CashCollection_driverId_collectedAt_idx" ON "CashCollection"("driverId", "collectedAt");

-- CreateIndex
CREATE INDEX "CashDeposit_driverId_createdAt_idx" ON "CashDeposit"("driverId", "createdAt");

-- AddForeignKey
ALTER TABLE "CashCollection" ADD CONSTRAINT "CashCollection_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A collection never goes below zero or above what was collected; deposits and netting rely on it.
ALTER TABLE "CashCollection" ADD CONSTRAINT "CashCollection_amounts_check" CHECK ("amountPaise" > 0 AND "outstandingPaise" >= 0 AND "outstandingPaise" <= "amountPaise");
ALTER TABLE "CashDeposit" ADD CONSTRAINT "CashDeposit_amount_check" CHECK ("amountPaise" > 0);
