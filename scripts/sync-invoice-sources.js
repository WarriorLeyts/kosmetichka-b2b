import { syncInvoiceSources } from "./invoice-source.js";
const since = process.argv.includes("--full") ? "2026-06-01" : new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
console.log("INVOICE_SYNC", JSON.stringify(await syncInvoiceSources(since, process.argv.includes("--apply"))));
