// Single-user sign-in.
//
// The passphrase lives only in the APP_PASSPHRASE secret. It's checked with SHA-256 and
// crypto.subtle.timingSafeEqual: cheap enough for the Workers Free 10 ms CPU limit, and with
// a long random passphrase a slow password hash adds nothing. A successful sign-in creates a
// random session token sent as an HttpOnly cookie; only its SHA-256 hash is stored in D1.
//
// Throttling: each client IP (CF-Connecting-IP) gets PER_IP_MAX failures per window, then is
// cooled down (the cooldown slides while it keeps trying). A separate, much higher global cap
// protects against attacks spread across many IPs.

import { ApiError, json, readJson } from "./http";

export const SESSION_COOKIE = "dl_session";
export const SESSION_DAYS = 180;
const DAY_MS = 86_400_000;

export const PER_IP_MAX = 10;
export const PER_IP_WINDOW_MS = 15 * 60_000;
export const PER_IP_COOLDOWN_MS = 15 * 60_000;
export const GLOBAL_MAX = 100;
export const GLOBAL_WINDOW_MS = 60 * 60_000;
export const GLOBAL_COOLDOWN_MS = 15 * 60_000;
export const MIN_PASSPHRASE_LENGTH = 16;

const encoder = new TextEncoder();

async function sha256(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", encoder.encode(text));
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function passphraseMatches(candidate: string, secret: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(candidate), sha256(secret)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}

interface AttemptRow {
  failures: number;
  window_start: number;
  locked_until: number;
}

async function readBucket(db: D1Database, bucket: string): Promise<AttemptRow | null> {
  return db
    .prepare("SELECT failures, window_start, locked_until FROM login_attempts WHERE bucket = ?1")
    .bind(bucket)
    .first<AttemptRow>();
}

/** Record a failed attempt; starts a cooldown once the bucket reaches `max` in its window. */
async function recordFailure(
  db: D1Database,
  bucket: string,
  max: number,
  windowMs: number,
  cooldownMs: number,
  now: number,
): Promise<void> {
  const row = await readBucket(db, bucket);
  const inWindow = row !== null && now - row.window_start < windowMs;
  const failures = inWindow ? row.failures + 1 : 1;
  const windowStart = inWindow ? row.window_start : now;
  const lockedUntil = failures >= max ? now + cooldownMs : (row?.locked_until ?? 0);
  await db
    .prepare(
      `INSERT INTO login_attempts (bucket, failures, window_start, locked_until) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (bucket) DO UPDATE SET failures = ?2, window_start = ?3, locked_until = ?4`,
    )
    .bind(bucket, failures, windowStart, lockedUntil)
    .run();
}

function cookieHeader(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

export async function login(request: Request, env: Env): Promise<Response> {
  const secret = env.APP_PASSPHRASE ?? "";
  if (secret.length < MIN_PASSPHRASE_LENGTH) {
    throw new ApiError(
      503,
      "not_configured",
      `The server's APP_PASSPHRASE secret is missing or shorter than ${MIN_PASSPHRASE_LENGTH} characters.`,
    );
  }
  const now = Date.now();
  const ipBucket = `ip:${clientIp(request)}`;
  const [ipRow, globalRow] = await Promise.all([readBucket(env.DB, ipBucket), readBucket(env.DB, "global")]);

  if (ipRow && ipRow.locked_until > now) {
    // Sliding cooldown: a client that keeps trying keeps itself locked out.
    await env.DB.prepare("UPDATE login_attempts SET locked_until = ?2 WHERE bucket = ?1")
      .bind(ipBucket, now + PER_IP_COOLDOWN_MS)
      .run();
    throw new ApiError(429, "too_many_attempts", "Too many wrong passphrases from this network. Try again in 15 minutes.");
  }
  if (globalRow && globalRow.locked_until > now) {
    throw new ApiError(429, "too_many_attempts", "Sign-in is paused for a few minutes after many failed attempts.");
  }

  const body = await readJson<{ passphrase?: unknown }>(request);
  const candidate = typeof body.passphrase === "string" ? body.passphrase : "";
  if (!(await passphraseMatches(candidate, secret))) {
    await recordFailure(env.DB, ipBucket, PER_IP_MAX, PER_IP_WINDOW_MS, PER_IP_COOLDOWN_MS, now);
    await recordFailure(env.DB, "global", GLOBAL_MAX, GLOBAL_WINDOW_MS, GLOBAL_COOLDOWN_MS, now);
    throw new ApiError(401, "wrong_passphrase", "That passphrase isn't right.");
  }

  const token = randomToken();
  const expires = now + SESSION_DAYS * DAY_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM login_attempts WHERE bucket = ?1").bind(ipBucket),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?1").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, created_at, expires_at, last_seen) VALUES (?1, ?2, ?3, ?2)").bind(
      hex(await sha256(token)),
      now,
      expires,
    ),
  ]);
  return json({ ok: true }, 200, { "Set-Cookie": cookieHeader(token, SESSION_DAYS * 86_400) });
}

/** Returns true if the request carries a valid, unexpired session. Extends it when used. */
export async function hasValidSession(request: Request, env: Env): Promise<boolean> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return false;
  const now = Date.now();
  const hash = hex(await sha256(token));
  const row = await env.DB.prepare("SELECT expires_at, last_seen FROM sessions WHERE token_hash = ?1")
    .bind(hash)
    .first<{ expires_at: number; last_seen: number }>();
  if (!row || row.expires_at <= now) return false;
  // Keep active sessions alive, writing at most once a day.
  if (now - row.last_seen > DAY_MS) {
    await env.DB.prepare("UPDATE sessions SET last_seen = ?2, expires_at = ?3 WHERE token_hash = ?1")
      .bind(hash, now, now + SESSION_DAYS * DAY_MS)
      .run();
  }
  return true;
}

export async function logout(request: Request, env: Env): Promise<Response> {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(hex(await sha256(token))).run();
  }
  return json({ ok: true }, 200, { "Set-Cookie": cookieHeader("", 0) });
}

/** Reject state-changing requests sent from another website. */
export function checkSameOrigin(request: Request): void {
  if (request.method === "GET" || request.method === "HEAD") return;
  const origin = request.headers.get("Origin");
  if (origin !== null && origin !== new URL(request.url).origin) {
    throw new ApiError(403, "cross_origin", "Requests from other websites aren't allowed.");
  }
}
