-- AlterTable: the old secret kept after a rotation; endpoints a platform added have no staff user; an operator's
-- switch-off the platform cannot undo.
ALTER TABLE "WebhookEndpoint" ADD COLUMN     "previousSecretEnc" TEXT,
ADD COLUMN     "previousSecretUntil" TIMESTAMP(3),
ADD COLUMN     "offByOperator" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "createdById" DROP NOT NULL;

-- AlterTable: the event sequence. Existing events are numbered in the order they were made (a BIGSERIAL column would
-- number them in storage order), then new ones continue from the highest.
CREATE SEQUENCE "WebhookEvent_sequence_seq";
ALTER TABLE "WebhookEvent" ADD COLUMN "sequence" BIGINT;
UPDATE "WebhookEvent" e SET "sequence" = n.rn
FROM (SELECT id, row_number() OVER (ORDER BY "createdAt", id) AS rn FROM "WebhookEvent") n
WHERE e.id = n.id;
SELECT setval('"WebhookEvent_sequence_seq"', COALESCE((SELECT max("sequence") FROM "WebhookEvent"), 0) + 1, false);
ALTER TABLE "WebhookEvent" ALTER COLUMN "sequence" SET DEFAULT nextval('"WebhookEvent_sequence_seq"'),
ALTER COLUMN "sequence" SET NOT NULL;
ALTER SEQUENCE "WebhookEvent_sequence_seq" OWNED BY "WebhookEvent"."sequence";

-- CreateIndex
CREATE UNIQUE INDEX "WebhookEvent_sequence_key" ON "WebhookEvent"("sequence");
