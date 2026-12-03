-- CreateEnum
CREATE TYPE "CarrierBookingStatus" AS ENUM ('PENDING', 'BOOKED', 'DELIVERED', 'CANCELLED', 'FAILED');

-- AlterEnum
ALTER TYPE "PartyRole" ADD VALUE 'CARRIER';

-- AlterTable
ALTER TABLE "Pod" ALTER COLUMN "submittedById" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Trip" ALTER COLUMN "vehicleId" DROP NOT NULL,
ALTER COLUMN "driverId" DROP NOT NULL,
ALTER COLUMN "createdById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "CarrierAccount" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "configEnc" TEXT NOT NULL,
    "webhookSecretEnc" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CarrierAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CarrierBooking" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "liveOrderId" TEXT,
    "carrierAccountId" TEXT NOT NULL,
    "tripId" TEXT,
    "status" "CarrierBookingStatus" NOT NULL DEFAULT 'PENDING',
    "externalRef" TEXT,
    "costPaise" INTEGER,
    "carrierState" TEXT,
    "rawStatus" TEXT,
    "trackingUrl" TEXT,
    "courierName" TEXT,
    "courierVehicle" TEXT,
    "podUrl" TEXT,
    "source" TEXT NOT NULL,
    "failureReason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastSyncAt" TIMESTAMP(3),

    CONSTRAINT "CarrierBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CarrierEvent" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "rawStatus" TEXT,
    "carrierState" TEXT,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CarrierEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CarrierAccount_code_key" ON "CarrierAccount"("code");

-- CreateIndex
CREATE UNIQUE INDEX "CarrierAccount_partyId_key" ON "CarrierAccount"("partyId");

-- CreateIndex
CREATE UNIQUE INDEX "CarrierBooking_liveOrderId_key" ON "CarrierBooking"("liveOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "CarrierBooking_tripId_key" ON "CarrierBooking"("tripId");

-- CreateIndex
CREATE INDEX "CarrierBooking_orderId_idx" ON "CarrierBooking"("orderId");

-- CreateIndex
CREATE INDEX "CarrierBooking_status_lastSyncAt_idx" ON "CarrierBooking"("status", "lastSyncAt");

-- CreateIndex
CREATE UNIQUE INDEX "CarrierBooking_carrierAccountId_externalRef_key" ON "CarrierBooking"("carrierAccountId", "externalRef");

-- CreateIndex
CREATE UNIQUE INDEX "CarrierEvent_bookingId_dedupeKey_key" ON "CarrierEvent"("bookingId", "dedupeKey");

-- AddForeignKey
ALTER TABLE "CarrierAccount" ADD CONSTRAINT "CarrierAccount_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "Party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarrierBooking" ADD CONSTRAINT "CarrierBooking_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarrierBooking" ADD CONSTRAINT "CarrierBooking_carrierAccountId_fkey" FOREIGN KEY ("carrierAccountId") REFERENCES "CarrierAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarrierBooking" ADD CONSTRAINT "CarrierBooking_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarrierEvent" ADD CONSTRAINT "CarrierEvent_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "CarrierBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A trip has our vehicle and driver, or neither (a carrier runs it).
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_vehicle_driver_together" CHECK (("vehicleId" IS NULL) = ("driverId" IS NULL));
