-- Reactivating a party switched every one of its logins back on, including one staff had switched off on its own.
-- A login closed by its party's suspension is now marked, and only marked logins reopen with the party.
ALTER TABLE "User" ADD COLUMN "suspendedWithParty" BOOLEAN NOT NULL DEFAULT false;

-- Logins already off under a suspended party cannot be told apart: they are marked, so they reopen with the party as
-- they would have before. An erased party is never reactivated, so its logins are left alone.
UPDATE "User" u
SET "suspendedWithParty" = true
FROM "Party" p
WHERE u."partyId" = p."id"
  AND u."active" = false
  AND p."status" = 'SUSPENDED'
  AND p."erasedAt" IS NULL;
