-- CreateEnum
CREATE TYPE "RemittanceStatus" AS ENUM ('DRAFT', 'PAID', 'CANCELLED');

-- AlterTable
ALTER TABLE "CashCollection" ADD COLUMN     "mode" "PaymentMode" NOT NULL DEFAULT 'CASH',
ADD COLUMN     "reference" TEXT;

-- AlterTable
ALTER TABLE "CashDeposit" ADD COLUMN     "expectedPaise" INTEGER,
ADD COLUMN     "note" TEXT,
ADD COLUMN     "routeId" TEXT,
ADD COLUMN     "shortPaise" INTEGER;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "codPaise" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fareAtDrop" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CodCollection" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "mode" "PaymentMode" NOT NULL,
    "reference" TEXT,
    "outstandingPaise" INTEGER NOT NULL,
    "upiConfirmedAt" TIMESTAMP(3),
    "upiConfirmedById" TEXT,
    "upiRejectedAt" TIMESTAMP(3),
    "upiRejectNote" TEXT,
    "collectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" TEXT NOT NULL,
    "remittanceId" TEXT,

    CONSTRAINT "CodCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodRemittance" (
    "id" TEXT NOT NULL,
    "remittanceNo" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "status" "RemittanceStatus" NOT NULL DEFAULT 'DRAFT',
    "totalPaise" INTEGER NOT NULL,
    "reference" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    "paidById" TEXT,

    CONSTRAINT "CodRemittance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CodCollection_orderId_key" ON "CodCollection"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "CodCollection_tripId_key" ON "CodCollection"("tripId");

-- CreateIndex
CREATE UNIQUE INDEX "CodCollection_reference_key" ON "CodCollection"("reference");

-- CreateIndex
CREATE INDEX "CodCollection_driverId_collectedAt_idx" ON "CodCollection"("driverId", "collectedAt");

-- CreateIndex
CREATE INDEX "CodCollection_customerId_remittanceId_idx" ON "CodCollection"("customerId", "remittanceId");

-- CreateIndex
CREATE INDEX "CodCollection_remittanceId_idx" ON "CodCollection"("remittanceId");

-- CreateIndex
CREATE UNIQUE INDEX "CodRemittance_remittanceNo_key" ON "CodRemittance"("remittanceNo");

-- CreateIndex
CREATE INDEX "CodRemittance_customerId_createdAt_idx" ON "CodRemittance"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "CodRemittance_status_idx" ON "CodRemittance"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CashCollection_reference_key" ON "CashCollection"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "CashDeposit_routeId_key" ON "CashDeposit"("routeId");

-- AddForeignKey
ALTER TABLE "CodCollection" ADD CONSTRAINT "CodCollection_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodCollection" ADD CONSTRAINT "CodCollection_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodCollection" ADD CONSTRAINT "CodCollection_remittanceId_fkey" FOREIGN KEY ("remittanceId") REFERENCES "CodRemittance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodRemittance" ADD CONSTRAINT "CodRemittance_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashDeposit" ADD CONSTRAINT "CashDeposit_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE SET NULL ON UPDATE CASCADE;

