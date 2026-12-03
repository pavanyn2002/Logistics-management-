-- CreateEnum
CREATE TYPE "DispatchStatus" AS ENUM ('SEARCHING', 'OFFERED', 'ASSIGNED', 'FAILED', 'STOPPED');

-- CreateEnum
CREATE TYPE "DriverOfferStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN', 'FAILED');

-- CreateTable
CREATE TABLE "Dispatch" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "status" "DispatchStatus" NOT NULL DEFAULT 'SEARCHING',
    "radiusStep" INTEGER NOT NULL DEFAULT 0,
    "offersMade" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "startedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Dispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriverOffer" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "distanceM" INTEGER NOT NULL,
    "earningPaise" INTEGER NOT NULL,
    "status" "DriverOfferStatus" NOT NULL DEFAULT 'OFFERED',
    "offeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "note" TEXT,

    CONSTRAINT "DriverOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Dispatch_orderId_key" ON "Dispatch"("orderId");

-- CreateIndex
CREATE INDEX "Dispatch_status_nextRunAt_idx" ON "Dispatch"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "DriverOffer_dispatchId_offeredAt_idx" ON "DriverOffer"("dispatchId", "offeredAt");

-- CreateIndex
CREATE INDEX "DriverOffer_driverId_status_idx" ON "DriverOffer"("driverId", "status");

-- CreateIndex
CREATE INDEX "DriverOffer_status_expiresAt_idx" ON "DriverOffer"("status", "expiresAt");

-- AddForeignKey
ALTER TABLE "Dispatch" ADD CONSTRAINT "Dispatch_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverOffer" ADD CONSTRAINT "DriverOffer_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "Dispatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverOffer" ADD CONSTRAINT "DriverOffer_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Counters and money are never negative.
ALTER TABLE "Dispatch" ADD CONSTRAINT "Dispatch_counts_check" CHECK ("radiusStep" >= 0 AND "offersMade" >= 0);
ALTER TABLE "DriverOffer" ADD CONSTRAINT "DriverOffer_amounts_check" CHECK ("distanceM" >= 0 AND "earningPaise" > 0);
