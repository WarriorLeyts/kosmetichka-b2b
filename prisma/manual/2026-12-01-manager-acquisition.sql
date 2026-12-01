BEGIN;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "managerAcquiredAt" TIMESTAMP(3);
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "managerAcquisitionEligible" BOOLEAN NOT NULL DEFAULT TRUE;
-- Existing assigned customers are not newly acquired. Re-running never changes an acquired timestamp.
UPDATE "Customer" SET "managerAcquisitionEligible" = FALSE
WHERE NULLIF(BTRIM("manager"), '') IS NOT NULL AND "managerAcquiredAt" IS NULL;
CREATE INDEX IF NOT EXISTS "Customer_managerAcquiredAt_idx" ON "Customer"("managerAcquiredAt");
COMMIT;
