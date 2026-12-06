-- CreateEnum
CREATE TYPE "CodNetting" AS ENUM ('DEFAULT', 'ON', 'OFF');

-- AlterTable: statements made before L44 netted nothing, so their COD is what was paid.
ALTER TABLE "CodRemittance" ADD COLUMN "codPaise" INTEGER,
ADD COLUMN "nettedPaise" INTEGER NOT NULL DEFAULT 0;
UPDATE "CodRemittance" SET "codPaise" = "totalPaise";
ALTER TABLE "CodRemittance" ALTER COLUMN "codPaise" SET NOT NULL;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "nettedPaise" INTEGER,
ADD COLUMN     "remittanceId" TEXT;

-- AlterTable
ALTER TABLE "Party" ADD COLUMN     "codNetting" "CodNetting" NOT NULL DEFAULT 'DEFAULT';

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_remittanceId_fkey" FOREIGN KEY ("remittanceId") REFERENCES "CodRemittance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "Invoice_remittanceId_idx" ON "Invoice"("remittanceId");
