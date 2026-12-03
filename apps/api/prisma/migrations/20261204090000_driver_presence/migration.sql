-- CreateTable
CREATE TABLE "DriverPresence" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "vehicleType" TEXT NOT NULL,
    "onlineAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "offlineAt" TIMESTAMP(3),
    "offlineReason" TEXT,

    CONSTRAINT "DriverPresence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DriverPresence_driverId_onlineAt_idx" ON "DriverPresence"("driverId", "onlineAt");

-- CreateIndex
CREATE INDEX "DriverPresence_vehicleId_offlineAt_idx" ON "DriverPresence"("vehicleId", "offlineAt");

-- CreateIndex
CREATE INDEX "DriverPresence_offlineAt_idx" ON "DriverPresence"("offlineAt");

