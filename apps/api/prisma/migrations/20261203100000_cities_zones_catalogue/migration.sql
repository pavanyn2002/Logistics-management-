-- CreateEnum
CREATE TYPE "ZoneKind" AS ENUM ('SERVICEABLE', 'EXCLUDED');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "cityId" TEXT;

-- AlterTable
ALTER TABLE "VehicleType" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "bodyHeightMm" INTEGER,
ADD COLUMN     "bodyLengthMm" INTEGER,
ADD COLUMN     "bodyWidthMm" INTEGER,
ADD COLUMN     "photoFileId" TEXT,
ADD COLUMN     "serviceTypes" "ServiceType"[] DEFAULT ARRAY['INTERCITY_FTL', 'CITY_ON_DEMAND', 'CITY_SCHEDULED']::"ServiceType"[],
ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "City" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "stateCode" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "centreLat" DOUBLE PRECISION,
    "centreLng" DOUBLE PRECISION,
    "scheduledTransitDays" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "City_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Zone" (
    "id" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ZoneKind" NOT NULL DEFAULT 'SERVICEABLE',
    "geometry" JSONB,
    "pincodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Zone_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "City_code_key" ON "City"("code");

-- CreateIndex
CREATE UNIQUE INDEX "City_name_key" ON "City"("name");

-- CreateIndex
CREATE INDEX "Zone_cityId_active_idx" ON "Zone"("cityId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "Zone_cityId_name_key" ON "Zone"("cityId", "name");

-- CreateIndex
CREATE INDEX "Order_cityId_createdAt_idx" ON "Order"("cityId", "createdAt");

-- AddForeignKey
ALTER TABLE "Zone" ADD CONSTRAINT "Zone_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Data: the seeded catalogue's service types (two- and three-wheelers same-city only; containers,
-- multi-axle trucks and trailers intercity only). Types the operator added keep every service type.
UPDATE "VehicleType" SET "serviceTypes" = ARRAY['CITY_ON_DEMAND', 'CITY_SCHEDULED']::"ServiceType"[]
  WHERE "code" IN ('TWO_WHEELER', 'THREE_WHEELER');
UPDATE "VehicleType" SET "serviceTypes" = ARRAY['INTERCITY_FTL']::"ServiceType"[]
  WHERE "code" IN ('CONTAINER_32FT_SXL', 'CONTAINER_32FT_MXL', 'TRUCK_10W', 'TRUCK_12W', 'TRUCK_14W', 'TRAILER_40FT');
UPDATE "VehicleType" SET "sortOrder" = CASE "code"
  WHEN 'TWO_WHEELER' THEN 10 WHEN 'THREE_WHEELER' THEN 20 WHEN 'TATA_ACE' THEN 30 WHEN 'PICKUP_8FT' THEN 40
  WHEN 'LCV_14FT' THEN 50 WHEN 'LCV_17FT' THEN 60 WHEN 'LCV_19FT' THEN 70 WHEN 'TRUCK_22FT' THEN 80
  WHEN 'CONTAINER_32FT_SXL' THEN 90 WHEN 'CONTAINER_32FT_MXL' THEN 100 WHEN 'TRUCK_10W' THEN 110
  WHEN 'TRUCK_12W' THEN 120 WHEN 'TRUCK_14W' THEN 130 WHEN 'TRAILER_40FT' THEN 140 ELSE 1000 END;

-- Data: the interim single-city service area (task L1b) becomes a city with one PIN code zone.
-- The old setting allowed any number of transit days (1.5) and any city text; the code falls back to a made-up one
-- when the name gives no usable slug (a name in another script).
INSERT INTO "City" ("id", "code", "name", "stateCode", "scheduledTransitDays", "updatedAt")
SELECT gen_random_uuid()::text,
       CASE WHEN slug ~ '^[a-z][a-z0-9-]{1,39}$' THEN slug ELSE 'city-' || substr(md5(name), 1, 8) END,
       name, state, days, CURRENT_TIMESTAMP
FROM (
  SELECT trim("value"->>'city') AS name,
         trim(both '-' from lower(regexp_replace("value"->>'city', '[^A-Za-z0-9]+', '-', 'g'))) AS slug,
         COALESCE("value"->>'stateCode', '') AS state,
         LEAST(GREATEST(COALESCE(round(("value"->>'transitDays')::numeric)::int, 1), 1), 30) AS days
  FROM "Setting"
  WHERE "key" = 'serviceArea' AND COALESCE(trim("value"->>'city'), '') <> ''
) area;

INSERT INTO "Zone" ("id", "cityId", "name", "kind", "pincodes", "updatedAt")
SELECT gen_random_uuid()::text, c."id", 'Service area', 'SERVICEABLE',
       ARRAY(SELECT p FROM jsonb_array_elements_text(s."value"->'pincodePrefixes') AS p WHERE p ~ '^[1-9][0-9]{2,5}$'),
       CURRENT_TIMESTAMP
FROM "Setting" s
JOIN "City" c ON c."name" = trim(s."value"->>'city')
WHERE s."key" = 'serviceArea' AND jsonb_typeof(s."value"->'pincodePrefixes') = 'array';

DELETE FROM "Setting" WHERE "key" = 'serviceArea';
