import pg from "pg";

// Match the existing Prisma/libpq meaning of sslmode=require for this dedicated
// connection. pg otherwise treats it as verify-full and rejects the database's
// private certificate. Explicit strict/CA verification remains strict.
export function priceImportDatabaseUrl(raw) {
  if (!raw) return raw;
  const url = new URL(raw);
  const mode = url.searchParams.get("sslmode");
  if (url.searchParams.get("sslaccept") === "strict") {
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.delete("uselibpqcompat");
  } else if (mode === "require" || mode === "prefer") {
    url.searchParams.set("uselibpqcompat", "true");
  }
  return url.toString();
}

/** One connection owns the lock for the entire import; the rollover uses this same lock. */
export async function withPriceImportLock(work, env = process.env, { wait = true } = {}) {
  const client = new pg.Client({ connectionString: priceImportDatabaseUrl(env.DATABASE_URL), connectionTimeoutMillis: 15_000, application_name: "kosmetichka-price-import-lock" });
  try {
    await client.connect();
    if (wait) await client.query("SELECT pg_advisory_lock(811202603)");
    else {
      const result = await client.query("SELECT pg_try_advisory_lock(811202603) AS locked");
      if (!result.rows[0]?.locked) throw Object.assign(new Error("Идёт обмен с 1С. Повторите сохранение после его завершения."), { code: "PRICE_IMPORT_BUSY" });
    }
    try { return await work(); }
    finally { await client.query("SELECT pg_advisory_unlock(811202603)"); }
  } finally { await client.end(); }
}
