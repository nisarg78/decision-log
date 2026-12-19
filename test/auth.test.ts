// Task 3: sign-in, sessions, throttling and cross-site protection.
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { call, PASSPHRASE, signIn } from "./helpers";

const wrong = (ip: string) => call("/api/auth/login", { body: { passphrase: "not it" }, ip });
const right = (ip: string) => call("/api/auth/login", { body: { passphrase: PASSPHRASE }, ip });

describe("sign-in", () => {
  it("rejects a wrong passphrase with 401", async () => {
    const res = await wrong("198.51.100.1");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "wrong_passphrase" });
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  it("blocks the 11th attempt from the same IP, even with the right passphrase", async () => {
    const ip = "198.51.100.2";
    for (let i = 1; i <= 10; i++) expect((await wrong(ip)).status, `attempt ${i}`).toBe(401);
    const eleventh = await right(ip);
    expect(eleventh.status).toBe(429);
    expect(await eleventh.json()).toMatchObject({ code: "too_many_attempts" });
  });

  it("still lets a different IP sign in (below the global cap)", async () => {
    expect((await right("198.51.100.3")).status).toBe(200);
  });

  it("keeps a throttled IP's cooldown sliding while it keeps trying", async () => {
    const ip = "198.51.100.4";
    for (let i = 0; i < 10; i++) await wrong(ip);
    const before = await env.DB.prepare("SELECT locked_until FROM login_attempts WHERE bucket = ?1")
      .bind(`ip:${ip}`)
      .first<{ locked_until: number }>();
    await new Promise((r) => setTimeout(r, 5));
    expect((await right(ip)).status).toBe(429);
    const after = await env.DB.prepare("SELECT locked_until FROM login_attempts WHERE bucket = ?1")
      .bind(`ip:${ip}`)
      .first<{ locked_until: number }>();
    expect(after!.locked_until).toBeGreaterThan(before!.locked_until);
  });

  it("resets an IP's failure count after a successful sign-in", async () => {
    const ip = "198.51.100.5";
    for (let i = 0; i < 9; i++) await wrong(ip);
    expect((await right(ip)).status).toBe(200);
    const row = await env.DB.prepare("SELECT * FROM login_attempts WHERE bucket = ?1").bind(`ip:${ip}`).first();
    expect(row).toBeNull();
  });

  it("sets a long-lived HttpOnly, Secure, SameSite=Strict cookie", async () => {
    const res = await right("198.51.100.6");
    const cookie = res.headers.get("Set-Cookie") ?? "";
    expect(cookie).toMatch(/^dl_session=[A-Za-z0-9_-]{40,};/);
    for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/", "Max-Age=15552000"]) {
      expect(cookie).toContain(flag);
    }
  });

  it("stores only a hash of the session token", async () => {
    const cookie = await signIn("198.51.100.7");
    const token = cookie.split("=")[1]!;
    const { results } = await env.DB.prepare("SELECT token_hash FROM sessions").all<{ token_hash: string }>();
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(r.token_hash).not.toContain(token);
    }
  });

  it("refuses to work with a missing or short APP_PASSPHRASE", async () => {
    for (const secret of [undefined, "short"]) {
      const req = new Request("https://decision-log.test/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.8" },
        body: JSON.stringify({ passphrase: secret ?? "" }),
      });
      const incoming = req as unknown as Request<unknown, IncomingRequestCfProperties>;
      const res = await worker.fetch(incoming, { ...env, APP_PASSPHRASE: secret as string }, createExecutionContext());
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: "not_configured" });
    }
  });
});

describe("sessions", () => {
  it("keeps protected routes behind sign-in", async () => {
    for (const path of ["/api/decisions", "/api/settings", "/api/anything"]) {
      const res = await call(path, { cookie: null });
      expect(res.status, path).toBe(401);
      expect(await res.json()).toMatchObject({ code: "signed_out" });
    }
    const forged = await call("/api/decisions", { cookie: "dl_session=forged-token-value" });
    expect(forged.status).toBe(401);
  });

  it("recognises a valid session and forgets it after sign-out", async () => {
    const cookie = await signIn("198.51.100.9");
    let res = await call("/api/auth/session", { cookie });
    expect(await res.json()).toEqual({ authenticated: true });
    // Signed in, an unknown route is a 404 rather than a 401.
    expect((await call("/api/anything", { cookie })).status).toBe(404);

    res = await call("/api/auth/logout", { method: "POST", cookie });
    expect(res.headers.get("Set-Cookie")).toContain("Max-Age=0");
    res = await call("/api/auth/session", { cookie });
    expect(await res.json()).toEqual({ authenticated: false });
    expect((await call("/api/anything", { cookie })).status).toBe(401);
  });

  it("rejects an expired session", async () => {
    const cookie = await signIn("198.51.100.10");
    await env.DB.prepare("UPDATE sessions SET expires_at = 1").run();
    const res = await call("/api/auth/session", { cookie });
    expect(await res.json()).toEqual({ authenticated: false });
  });
});

describe("cross-site protection", () => {
  it("refuses state-changing requests from another website", async () => {
    const res = await call("/api/auth/login", {
      body: { passphrase: PASSPHRASE },
      ip: "198.51.100.11",
      origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "cross_origin" });
  });

  it("sends noindex and no-store on API responses", async () => {
    const res = await call("/api/health");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
