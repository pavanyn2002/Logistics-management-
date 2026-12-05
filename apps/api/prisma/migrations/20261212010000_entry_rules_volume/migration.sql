-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "volumeL" INTEGER;

-- AlterTable
ALTER TABLE "VehicleType" ADD COLUMN     "gvwKg" INTEGER;

-- CreateTable
CREATE TABLE "EntryRule" (
    "id" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "zoneId" TEXT,
    "name" TEXT NOT NULL,
    "minGvwKg" INTEGER,
    "weekdays" INTEGER[],
    "fromMinute" INTEGER NOT NULL,
    "toMinute" INTEGER NOT NULL,
    "source" TEXT,
    "verify" BOOLEAN NOT NULL DEFAULT true,
    "validFrom" TEXT NOT NULL,
    "validTo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT NOT NULL,

    CONSTRAINT "EntryRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EntryRule_cityId_idx" ON "EntryRule"("cityId");

-- AddForeignKey
ALTER TABLE "EntryRule" ADD CONSTRAINT "EntryRule_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntryRule" ADD CONSTRAINT "EntryRule_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "Zone"("id") ON DELETE SET NULL ON UPDATE CASCADE;

