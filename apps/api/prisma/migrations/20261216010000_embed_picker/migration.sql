-- AlterTable
ALTER TABLE "ApiClient" ADD COLUMN     "embedKey" TEXT,
ADD COLUMN     "embedOrigins" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "SlotBooking" ADD COLUMN     "viaPicker" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "ApiClient_embedKey_key" ON "ApiClient"("embedKey");

