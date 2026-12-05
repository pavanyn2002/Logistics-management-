-- AlterEnum
ALTER TYPE "TripStatus" ADD VALUE 'REBOOKED';

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "receiverNote" TEXT,
ADD COLUMN     "receiverNoteAt" TIMESTAMP(3),
ADD COLUMN     "toHub" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "nextNoticeAt" TIMESTAMP(3),
ADD COLUMN     "windowNoticeAt" TIMESTAMP(3);

