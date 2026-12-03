-- CreateEnum
CREATE TYPE "DropChangeStatus" AS ENUM ('PROPOSED', 'ACCEPTED', 'SUPERSEDED');

-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE 'RETURNED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "TripStatus" ADD VALUE 'HELD';
ALTER TYPE "TripStatus" ADD VALUE 'RETURNING';
ALTER TYPE "TripStatus" ADD VALUE 'RETURNED';

-- AlterTable
ALTER TABLE "FareRule" ADD COLUMN     "returnChargeBps" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "returnToSender" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PickupCode" (
    "tripId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "fails" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PickupCode_pkey" PRIMARY KEY ("tripId")
);

-- CreateTable
CREATE TABLE "TripMessage" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "preset" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TripMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DropChange" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "tripId" TEXT,
    "status" "DropChangeStatus" NOT NULL DEFAULT 'PROPOSED',
    "drop" JSONB NOT NULL,
    "oldPricePaise" INTEGER NOT NULL,
    "newPricePaise" INTEGER NOT NULL,
    "lines" JSONB NOT NULL,
    "fareRuleId" TEXT,
    "distanceKm" INTEGER,
    "oldHirePaise" INTEGER,
    "newHirePaise" INTEGER,
    "requestedById" TEXT NOT NULL,
    "acceptedById" TEXT,
    "acceptedNote" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DropChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TripMessage_tripId_createdAt_idx" ON "TripMessage"("tripId", "createdAt");

-- CreateIndex
CREATE INDEX "DropChange_orderId_createdAt_idx" ON "DropChange"("orderId", "createdAt");

-- AddForeignKey
ALTER TABLE "PickupCode" ADD CONSTRAINT "PickupCode_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripMessage" ADD CONSTRAINT "TripMessage_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DropChange" ADD CONSTRAINT "DropChange_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DropChange" ADD CONSTRAINT "DropChange_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

