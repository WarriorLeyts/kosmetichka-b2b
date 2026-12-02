-- Additive rollout before deploying the Prisma client that reads these fields.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "categoryCMega" TEXT;
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "categoryCMegaRef" TEXT;
CREATE INDEX IF NOT EXISTS "Product_categoryCMegaRef_idx" ON "Product" ("categoryCMegaRef");
