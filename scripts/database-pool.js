/** Bounded pools for a database with 25 connections (3 reserved); leave room for concurrent
 * imports, maintenance and the monitor. Imports do their database work sequentially.
 * Explicit deployment settings win. Do not change TLS, host, credentials or other URL options.
 */
export function databasePoolUrl(raw, workload = "web") {
  if (!raw) return undefined;
  const url = new URL(raw);
  if (!url.searchParams.has("connection_limit")) url.searchParams.set("connection_limit", workload === "import" ? "1" : "8");
  if (!url.searchParams.has("pool_timeout")) url.searchParams.set("pool_timeout", "10");
  if (!url.searchParams.has("application_name")) url.searchParams.set("application_name", workload === "import" ? "kosmetichka-import" : "kosmetichka-web");
  return url.toString();
}
