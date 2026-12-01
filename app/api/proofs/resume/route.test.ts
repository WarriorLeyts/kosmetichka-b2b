import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ findUnique: vi.fn(), compare: vi.fn(), check: vi.fn(), clear: vi.fn(), token: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { customer: { findUnique: m.findUnique } } }));
vi.mock("bcryptjs", () => ({ default: { compare: m.compare } }));
vi.mock("@/lib/loginAttempts", () => ({ checkLoginLimits: m.check, clearLoginAttempts: m.clear }));
vi.mock("@/lib/proofs", () => ({ createProofToken: m.token }));
import { POST } from "./route";
const request = (extra = {}) => new Request("https://site/api/proofs/resume", { method: "POST", body: JSON.stringify({ customerId: 7, login: "test@example.com", password: "password", ...extra }) });
beforeEach(() => {
  vi.resetAllMocks(); m.check.mockResolvedValue(true); m.compare.mockResolvedValue(true); m.token.mockResolvedValue("proof-only-pass");
  m.findUnique.mockResolvedValue({ id: 7, email: "test@example.com", phone: "89148212355", password: "hashed", isActive: true, isApproved: false });
});
describe("recover an application's upload pass", () => {
  it("allows a pending applicant to resume without issuing a login cookie", async () => {
    const r = await POST(request()); expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ proofToken: "proof-only-pass", proofCustomerId: 7 });
    expect(r.headers.get("set-cookie")).toBeNull(); expect(r.headers.get("cache-control")).toBe("no-store");
    expect(m.token).toHaveBeenCalledWith(7); expect(m.clear).toHaveBeenCalledOnce(); expect(m.clear).toHaveBeenCalledWith("login_acct_test@example.com");
  });
  it("normalizes a Russian phone and scopes the credentials to the saved owner", async () => {
    expect((await POST(request({ login: "+7 914 821-23-55" }))).status).toBe(200);
    expect(m.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7 } }));
  });
  it.each([{ password: "wrong" }, { login: "other@example.com" }, { customerId: 8 }])("rejects credentials belonging to another application: %j", async extra => {
    if (extra.password) m.compare.mockResolvedValue(false);
    if (extra.customerId) m.findUnique.mockResolvedValue(null);
    expect((await POST(request(extra))).status).toBe(401); expect(m.token).not.toHaveBeenCalled();
  });
  it("does not give a new pass to a disabled account", async () => {
    m.findUnique.mockResolvedValue({ id: 7, email: "test@example.com", password: "hashed", isActive: false });
    expect((await POST(request())).status).toBe(403); expect(m.token).not.toHaveBeenCalled();
  });
  it("rate limits recovery before querying account data", async () => {
    m.check.mockResolvedValue(false); expect((await POST(request())).status).toBe(429); expect(m.findUnique).not.toHaveBeenCalled();
  });
  it("rejects structured credentials and an invalid owner", async () => {
    expect((await POST(request({ login: { not: "" } }))).status).toBe(400);
    expect((await POST(request({ customerId: "7" }))).status).toBe(400); expect(m.findUnique).not.toHaveBeenCalled();
  });
});
