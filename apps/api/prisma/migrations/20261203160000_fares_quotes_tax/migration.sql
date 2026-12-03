-- CreateEnum
CREATE TYPE "TaxMode" AS ENUM ('GTA', 'DELIVERY', 'EXEMPT');

-- CreateEnum
CREATE TYPE "PricingSource" AS ENUM ('RATE_CARD', 'FARE_ENGINE', 'MANUAL');

-- CreateEnum
CREATE TYPE "EarningKind" AS ENUM ('SHARE', 'FIXED_PLUS_KM');

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "taxMode" "TaxMode" NOT NULL DEFAULT 'GTA',
ALTER COLUMN "gstMode" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "fareLines" JSONB,
ADD COLUMN     "fareRuleId" TEXT,
ADD COLUMN     "helpers" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pricing" "PricingSource",
ADD COLUMN     "quoteId" TEXT,
ADD COLUMN     "taxMode" "TaxMode" NOT NULL DEFAULT 'GTA';

-- AlterTable
ALTER TABLE "Settlement" ADD COLUMN     "grossPaise" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tdsCatchUpPaise" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tdsReason" TEXT,
ADD COLUMN     "tdsSection" TEXT,
ADD COLUMN     "tdsTaxedPaise" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "earningRuleId" TEXT;

-- CreateTable
CREATE TABLE "FareRule" (
    "id" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "vehicleType" TEXT NOT NULL,
    "serviceType" "ServiceType" NOT NULL,
    "baseFarePaise" INTEGER NOT NULL,
    "includedKm" INTEGER NOT NULL DEFAULT 0,
    "perKmPaise" INTEGER NOT NULL,
    "perMinPaise" INTEGER NOT NULL DEFAULT 0,
    "minFarePaise" INTEGER NOT NULL DEFAULT 0,
    "helperPaise" INTEGER NOT NULL DEFAULT 0,
    "waitingFreeMin" INTEGER NOT NULL DEFAULT 0,
    "waitingPerMinPaise" INTEGER NOT NULL DEFAULT 0,
    "nightStartMin" INTEGER,
    "nightEndMin" INTEGER,
    "nightSurchargeBps" INTEGER NOT NULL DEFAULT 0,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FareRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EarningRule" (
    "id" TEXT NOT NULL,
    "vehicleType" TEXT NOT NULL,
    "kind" "EarningKind" NOT NULL,
    "shareBps" INTEGER,
    "fixedPaise" INTEGER,
    "perKmPaise" INTEGER,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EarningRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Quote" (
    "id" TEXT NOT NULL,
    "channel" "OrderChannel" NOT NULL,
    "customerId" TEXT NOT NULL,
    "apiClientId" TEXT,
    "serviceType" "ServiceType" NOT NULL,
    "vehicleType" TEXT NOT NULL,
    "cityId" TEXT,
    "pricing" "PricingSource" NOT NULL,
    "fareRuleId" TEXT,
    "laneRateId" TEXT,
    "terms" JSONB NOT NULL,
    "lines" JSONB NOT NULL,
    "totalPaise" INTEGER NOT NULL,
    "distanceM" INTEGER,
    "durationMin" INTEGER,
    "estimated" BOOLEAN NOT NULL,
    "atNight" BOOLEAN NOT NULL DEFAULT false,
    "pickupAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "orderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Quote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FareRule_cityId_vehicleType_serviceType_validFrom_idx" ON "FareRule"("cityId", "vehicleType", "serviceType", "validFrom");

-- CreateIndex
CREATE INDEX "EarningRule_vehicleType_validFrom_idx" ON "EarningRule"("vehicleType", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "Quote_orderId_key" ON "Quote"("orderId");

-- CreateIndex
CREATE INDEX "Quote_expiresAt_idx" ON "Quote"("expiresAt");

-- CreateIndex
CREATE INDEX "Settlement_supplierId_approvedAt_idx" ON "Settlement"("supplierId", "approvedAt");

-- AddForeignKey
ALTER TABLE "FareRule" ADD CONSTRAINT "FareRule_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FareRule" ADD CONSTRAINT "FareRule_vehicleType_fkey" FOREIGN KEY ("vehicleType") REFERENCES "VehicleType"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EarningRule" ADD CONSTRAINT "EarningRule_vehicleType_fkey" FOREIGN KEY ("vehicleType") REFERENCES "VehicleType"("code") ON DELETE RESTRICT ON UPDATE CASCADE;



-- Settlements made before TDS thresholds: the gross they were worked out on, and where TDS was taken, the amount
-- taxed. Their reason stays empty unless TDS was taken, so none of them counts as an untaxed amount to catch up.
UPDATE "Settlement" SET "grossPaise" = GREATEST(0, "hirePaise" + "additionsPaise" - "deductionsPaise");
UPDATE "Settlement" SET "tdsTaxedPaise" = "grossPaise", "tdsReason" = 'RATE' WHERE "tdsPaise" > 0;
