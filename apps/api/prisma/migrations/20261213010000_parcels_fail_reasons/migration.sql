-- CreateEnum
CREATE TYPE "FailReason" AS ENUM ('RECEIVER_ABSENT', 'PREMISES_CLOSED', 'REFUSED', 'WRONG_ADDRESS', 'NO_ACCESS', 'OTHER');

-- AlterTable
ALTER TABLE "Pod" ADD COLUMN     "signatureFileId" TEXT;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "failReason" "FailReason";

-- CreateTable
CREATE TABLE "Parcel" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "loadedAt" TIMESTAMP(3),
    "loadedById" TEXT,
    "droppedAt" TIMESTAMP(3),
    "droppedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Parcel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Parcel_code_key" ON "Parcel"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Parcel_orderId_seq_key" ON "Parcel"("orderId", "seq");

-- AddForeignKey
ALTER TABLE "Parcel" ADD CONSTRAINT "Parcel_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
