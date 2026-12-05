-- CreateEnum
CREATE TYPE "Employment" AS ENUM ('GIG', 'EMPLOYED');

-- CreateEnum
CREATE TYPE "RouteCostKind" AS ENUM ('DRIVER', 'VEHICLE', 'FUEL', 'TOLL', 'OTHER');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "ownGoods" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Party" ADD COLUMN     "employerId" TEXT,
ADD COLUMN     "employment" "Employment" NOT NULL DEFAULT 'GIG',
ADD COLUMN     "homeHubId" TEXT,
ADD COLUMN     "ownStore" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "ownFleet" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ownFleetEmployerId" TEXT;

-- CreateTable
CREATE TABLE "DriverShift" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "DriverShift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RouteCost" (
    "id" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "kind" "RouteCostKind" NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RouteCost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DriverShift_driverId_startsAt_idx" ON "DriverShift"("driverId", "startsAt");

-- CreateIndex
CREATE INDEX "DriverShift_hubId_startsAt_idx" ON "DriverShift"("hubId", "startsAt");

-- CreateIndex
CREATE INDEX "RouteCost_routeId_idx" ON "RouteCost"("routeId");

-- AddForeignKey
ALTER TABLE "Party" ADD CONSTRAINT "Party_employerId_fkey" FOREIGN KEY ("employerId") REFERENCES "Party"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Party" ADD CONSTRAINT "Party_homeHubId_fkey" FOREIGN KEY ("homeHubId") REFERENCES "Hub"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverShift" ADD CONSTRAINT "DriverShift_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverShift" ADD CONSTRAINT "DriverShift_hubId_fkey" FOREIGN KEY ("hubId") REFERENCES "Hub"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteCost" ADD CONSTRAINT "RouteCost_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE CASCADE ON UPDATE CASCADE;

