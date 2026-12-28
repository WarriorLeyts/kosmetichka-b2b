-- Apply before deploying the new Prisma client.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "teamImport" boolean NOT NULL DEFAULT false;
