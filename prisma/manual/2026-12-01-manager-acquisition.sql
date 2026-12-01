BEGIN;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "managerAcquiredAt" TIMESTAMP(3);
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "managerAcquisitionEligible" BOOLEAN NOT NULL DEFAULT TRUE;
-- Existing assigned customers are not newly acquired. Re-running never changes an acquired timestamp.
UPDATE "Customer" SET "managerAcquisitionEligible" = FALSE
WHERE NULLIF(BTRIM("manager"), '') IS NOT NULL AND "managerAcquiredAt" IS NULL;
CREATE OR REPLACE FUNCTION kosmetichka_manager_acquisition_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."managerAcquisitionEligible" := NULLIF(BTRIM(NEW."manager"), '') IS NULL;
    NEW."managerAcquiredAt" := NULL;
  ELSE
    IF OLD."managerAcquiredAt" IS NOT NULL THEN NEW."managerAcquiredAt" := OLD."managerAcquiredAt"; END IF;
    IF NOT OLD."managerAcquisitionEligible" THEN
      NEW."managerAcquisitionEligible" := FALSE;
      NEW."managerAcquiredAt" := OLD."managerAcquiredAt";
    ELSIF NULLIF(BTRIM(NEW."manager"), '') IS NOT NULL AND NEW."managerAcquiredAt" IS NULL THEN
      -- Imports / automatic matches must never later become manual acquisitions after an unlink.
      NEW."managerAcquisitionEligible" := FALSE;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS kosmetichka_manager_acquisition_guard ON "Customer";
CREATE TRIGGER kosmetichka_manager_acquisition_guard BEFORE INSERT OR UPDATE ON "Customer"
FOR EACH ROW EXECUTE FUNCTION kosmetichka_manager_acquisition_guard();
CREATE INDEX IF NOT EXISTS "Customer_managerAcquiredAt_idx" ON "Customer"("managerAcquiredAt");
COMMIT;
