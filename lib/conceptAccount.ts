import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { resolveJwtSecret } from "./jwtSecret";

export function conceptSession(user: {id:number; login:string; password:string}) {
  return "cs-" + createHmac("sha256", resolveJwtSecret())
    .update(JSON.stringify(["concept", user.id, user.login, user.password])).digest("hex");
}
export function legacyMatch(stored: string, key: string) {
  const digest = "legacy:" + createHash("sha256").update(key).digest("hex");
  return /^legacy:[a-f0-9]{64}$/.test(stored) && timingSafeEqual(Buffer.from(stored), Buffer.from(digest));
}
export function legacyPassword(stored: string, password: string) {
  return legacyMatch(stored, createHash("sha256").update(password).digest("hex"));
}
