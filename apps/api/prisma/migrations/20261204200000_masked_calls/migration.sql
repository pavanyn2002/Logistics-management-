-- CreateEnum
CREATE TYPE "CallDirection" AS ENUM ('BRIDGE', 'INBOUND');

-- CreateEnum
CREATE TYPE "CallParty" AS ENUM ('DRIVER', 'CUSTOMER', 'CONSIGNEE');

-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('REQUESTED', 'RINGING', 'IN_PROGRESS', 'COMPLETED', 'NO_ANSWER', 'BUSY', 'FAILED', 'REFUSED');

-- CreateTable
CREATE TABLE "VoiceAccount" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "configEnc" TEXT NOT NULL,
    "webhookSecretEnc" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VoiceAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Call" (
    "id" TEXT NOT NULL,
    "tripId" TEXT,
    "direction" "CallDirection" NOT NULL,
    "fromParty" "CallParty",
    "toParty" "CallParty",
    "fromPhone" TEXT NOT NULL,
    "toPhone" TEXT,
    "userId" TEXT,
    "status" "CallStatus" NOT NULL DEFAULT 'REQUESTED',
    "providerCode" TEXT NOT NULL,
    "providerRef" TEXT,
    "recorded" BOOLEAN NOT NULL DEFAULT false,
    "recordingUrl" TEXT,
    "durationSec" INTEGER,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Call_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VoiceAccount_code_key" ON "VoiceAccount"("code");

-- CreateIndex
CREATE INDEX "Call_tripId_createdAt_idx" ON "Call"("tripId", "createdAt");

-- CreateIndex
CREATE INDEX "Call_createdAt_idx" ON "Call"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Call_providerCode_providerRef_key" ON "Call"("providerCode", "providerRef");

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A recording is kept only for a call made while recording was on; a refused inbound call is the only one with no trip.
ALTER TABLE "Call" ADD CONSTRAINT "Call_recording" CHECK ("recordingUrl" IS NULL OR "recorded");
ALTER TABLE "Call" ADD CONSTRAINT "Call_duration" CHECK ("durationSec" IS NULL OR "durationSec" >= 0);
ALTER TABLE "Call" ADD CONSTRAINT "Call_trip" CHECK (("status" = 'REFUSED') = ("tripId" IS NULL));
