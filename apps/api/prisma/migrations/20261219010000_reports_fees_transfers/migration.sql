-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "transferToHubId" TEXT;

-- AlterTable
ALTER TABLE "SlotTemplate" ADD COLUMN     "feePaise" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "Order_transferToHubId_status_idx" ON "Order"("transferToHubId", "status");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_transferToHubId_fkey" FOREIGN KEY ("transferToHubId") REFERENCES "Hub"("id") ON DELETE SET NULL ON UPDATE CASCADE;

