import pg from "pg";

/** One connection owns the lock for the entire import; the rollover uses this same lock. */
export async function withPriceImportLock(work, env = process.env) {
  const client = new pg.Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 15_000, application_name: "kosmetichka-price-import-lock" });
  try {
    await client.connect();
    await client.query("SELECT pg_advisory_lock(811202603)");
    try { return await work(); }
    finally { await client.query("SELECT pg_advisory_unlock(811202603)"); }
  } finally { await client.end(); }
}
