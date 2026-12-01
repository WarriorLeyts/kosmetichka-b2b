-- Nullable snapshot for campaign qualification before card repricing.
-- Safe before application deployment; no accepted prices or order lines are changed.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "promotionParticipation" JSONB;
COMMIT;
