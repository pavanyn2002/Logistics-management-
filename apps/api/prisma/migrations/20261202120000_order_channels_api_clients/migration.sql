-- CreateEnum
CREATE TYPE "OrderChannel" AS ENUM ('CONSOLE', 'API', 'BOOKING', 'UPLOAD');

-- CreateEnum
CREATE TYPE "ServiceType" AS ENUM ('INTERCITY_FTL', 'CITY_ON_DEMAND', 'CITY_SCHEDULED');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "apiClientId" TEXT,
ADD COLUMN     "channel" "OrderChannel" NOT NULL DEFAULT 'CONSOLE',
ADD COLUMN     "externalRef" TEXT,
ADD COLUMN     "externalRequestHash" TEXT,
ADD COLUMN     "serviceType" "ServiceType" NOT NULL DEFAULT 'INTERCITY_FTL';

-- CreateTable
CREATE TABLE "ApiClient" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApiClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApiClient_customerId_idx" ON "ApiClient"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_prefix_key" ON "ApiKey"("prefix");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "ApiKey_clientId_idx" ON "ApiKey"("clientId");

-- CreateIndex
CREATE INDEX "Order_apiClientId_createdAt_idx" ON "Order"("apiClientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_apiClientId_externalRef_key" ON "Order"("apiClientId", "externalRef");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_apiClientId_fkey" FOREIGN KEY ("apiClientId") REFERENCES "ApiClient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiClient" ADD CONSTRAINT "ApiClient_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ApiClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

