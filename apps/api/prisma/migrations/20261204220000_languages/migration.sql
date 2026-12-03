-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "language" TEXT NOT NULL DEFAULT 'en';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "language" TEXT;


-- A party's language is chosen, not assumed: unset means the install's default language.
ALTER TABLE "Party" ALTER COLUMN "preferredLanguage" DROP NOT NULL, ALTER COLUMN "preferredLanguage" DROP DEFAULT;

-- Until now every message went in English whatever this said, and new parties got 'hi' (or the booking app's 'en')
-- without anyone choosing it: start everyone on the install's default rather than switch them to Hindi unasked.
UPDATE "Party" SET "preferredLanguage" = NULL;
