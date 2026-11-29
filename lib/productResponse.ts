import { NextResponse } from "next/server";

/** Product prices and availability are live, and differ by the authenticated viewer. */
export function noStoreProductResponse<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "private, no-store");
  const vary = new Set((response.headers.get("Vary") ?? "").split(",").map(s => s.trim()).filter(Boolean));
  vary.add("Cookie");
  vary.add("X-Kosmetichka-Client");
  response.headers.set("Vary", [...vary].join(", "));
  return response;
}

export function productJson(body: unknown, init?: ResponseInit) {
  return noStoreProductResponse(NextResponse.json(body, init));
}
