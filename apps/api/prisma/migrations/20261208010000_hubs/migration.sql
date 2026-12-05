-- CreateEnum
CREATE TYPE "HubKind" AS ENUM ('STORE', 'WAREHOUSE', 'DARK_STORE', 'HUB');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "hubId" TEXT;

-- CreateTable
CREATE TABLE "Hub" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "HubKind" NOT NULL DEFAULT 'STORE',
    "addressLine" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "cityId" TEXT NOT NULL,
    "contactName" TEXT,
    "contactPhone" TEXT,
    "openingHours" JSONB NOT NULL,
    "holidays" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "vehicleTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "pincodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priority" INTEGER NOT NULL DEFAULT 100,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Hub_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_HubToZone" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_HubToZone_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "Hub_cityId_active_idx" ON "Hub"("cityId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "Hub_ownerId_code_key" ON "Hub"("ownerId", "code");

-- CreateIndex
CREATE INDEX "_HubToZone_B_index" ON "_HubToZone"("B");

-- CreateIndex
CREATE INDEX "Order_hubId_createdAt_idx" ON "Order"("hubId", "createdAt");

-- AddForeignKey
ALTER TABLE "Hub" ADD CONSTRAINT "Hub_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Hub" ADD CONSTRAINT "Hub_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_hubId_fkey" FOREIGN KEY ("hubId") REFERENCES "Hub"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_HubToZone" ADD CONSTRAINT "_HubToZone_A_fkey" FOREIGN KEY ("A") REFERENCES "Hub"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_HubToZone" ADD CONSTRAINT "_HubToZone_B_fkey" FOREIGN KEY ("B") REFERENCES "Zone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

