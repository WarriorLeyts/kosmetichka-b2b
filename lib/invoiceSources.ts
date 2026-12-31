import { execFile } from "node:child_process";
import path from "node:path";
import { appRoot } from "./syncRunner";

let started = false;
let running = false;
let lastFull = 0;

/** Invoices are created in UNF after the website has finished exporting the order. */
export function startInvoiceSources() {
  if (started || process.env.ORDERS_TO_1C !== "odata" || process.env.INVOICE_SOURCES === "off") return;
  started = true;
  function run() {
    if (running) return;
    running = true;
    const full = Date.now() - lastFull > 86400000;
    const args = [path.join(appRoot(), "scripts", "sync-invoice-sources.js"), "--apply"];
    if (full) args.push("--full");
    execFile(process.execPath, args, { timeout: 600000 }, (err, output) => {
      running = false;
      if (err) console.error("[invoice-sources]", err.message);
      else {
        if (full) lastFull = Date.now();
        console.log("[invoice-sources]", output.trim());
      }
    });
  }
  setTimeout(run, 60000).unref();
  setInterval(run, 5 * 60000).unref();
}
