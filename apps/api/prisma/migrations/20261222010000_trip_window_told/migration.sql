-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "windowFrom" TIMESTAMP(3),
ADD COLUMN     "windowRecheckAt" TIMESTAMP(3),
ADD COLUMN     "windowTo" TIMESTAMP(3);

