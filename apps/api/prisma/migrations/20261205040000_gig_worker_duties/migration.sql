-- CreateEnum
CREATE TYPE "DeactivationStatus" AS ENUM ('NOTICE', 'IN_EFFECT', 'WITHDRAWN', 'REVERSED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "TicketCategory" ADD VALUE 'PAYMENT';
ALTER TYPE "TicketCategory" ADD VALUE 'DEACTIVATION';
ALTER TYPE "TicketCategory" ADD VALUE 'ALLOCATION';
ALTER TYPE "TicketCategory" ADD VALUE 'CONDUCT';
ALTER TYPE "TicketCategory" ADD VALUE 'SAFETY';

-- AlterTable
ALTER TABLE "Party" ADD COLUMN     "eshramUan" TEXT,
ADD COLUMN     "stateWorkerId" TEXT;

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "forDriver" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "DriverTerms" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "text" JSONB NOT NULL,
    "changeSummary" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT NOT NULL,

    CONSTRAINT "DriverTerms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Deactivation" (
    "id" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "ground" TEXT NOT NULL,
    "reasons" TEXT NOT NULL,
    "immediate" BOOLEAN NOT NULL,
    "noticeAt" TIMESTAMP(3) NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "status" "DeactivationStatus" NOT NULL DEFAULT 'NOTICE',
    "createdById" TEXT NOT NULL,
    "appliedAt" TIMESTAMP(3),
    "appealText" TEXT,
    "appealAt" TIMESTAMP(3),
    "appealDecision" TEXT,
    "appealNote" TEXT,
    "appealDecidedById" TEXT,
    "appealDecidedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closedNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Deactivation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DriverTerms_version_key" ON "DriverTerms"("version");

-- CreateIndex
CREATE INDEX "DriverTerms_effectiveFrom_idx" ON "DriverTerms"("effectiveFrom");

-- CreateIndex
CREATE INDEX "Deactivation_status_effectiveAt_idx" ON "Deactivation"("status", "effectiveAt");

-- CreateIndex
CREATE INDEX "Deactivation_partyId_idx" ON "Deactivation"("partyId");

-- AddForeignKey
ALTER TABLE "Deactivation" ADD CONSTRAINT "Deactivation_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "Party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

