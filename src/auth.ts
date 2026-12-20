// Single-user sign-in.
//
// The passphrase lives only in the APP_PASSPHRASE secret. It's checked with SHA-256 and
// crypto.subtle.timingSafeEqual: cheap enough for the Workers Free 10 ms CPU limit, and with
// a long random passphrase a slow password hash adds nothing. A successful sign-in creates a
// random session token sent as an HttpOnly cookie; only its SHA-256 hash is stored in D1.
//
// Throttling: each client IP (CF-Connecting-IP) gets PER_IP_MAX attempts per window, counted
// atomically before the passphrase is checked; after that it's cooled down (the cooldown slides
// while it keeps trying). A separate, much higher global cap pauses networks that have already
// failed, which limits attacks spread across many IPs without locking out the owner.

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
/** Passphrases printed in this project's docs and examples: never accepted as the real one (SEC-02). */
const PUBLISHED_EXAMPLES = new Set(["use-a-long-random-passphrase-here", "copper-lantern-brisk-oatmeal-harbor"]);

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

/** Short fingerprint of the current passphrase, stored with each session (SEC-06). */
async function passphraseFingerprint(secret: string): Promise<string> {
  return hex(await sha256(`decision-log-session-v1:${secret}`)).slice(0, 32);
}

export async function passphraseMatches(candidate: string, secret: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(candidate), sha256(secret)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}

interface Reservation {
  failures: number;
  locked_until: number;
}

/**
 * Count this attempt *before* the passphrase is checked, in one atomic statement, so parallel
 * requests can't all read the same count (SEC-01). Returns the bucket after counting.
 *
 * - A bucket whose cooldown has ended, or whose window has passed, starts fresh at 1 (SEC-03:
 *   one wrong guess after a cooldown doesn't re-lock it for another 15 minutes).
 * - Going over `max` starts a cooldown; trying again during a cooldown slides it forward.
 * SQLite evaluates every SET expression against the row as it was before the update.
 */
async function reserveAttempt(
  db: D1Database,
  bucket: string,
  max: number,
  windowMs: number,
  cooldownMs: number,
  now: number,
): Promise<Reservation> {
  const fresh = "((locked_until > 0 AND locked_until <= ?2) OR (locked_until = 0 AND ?2 - window_start >= ?3))";
  const row = await db
    .prepare(
      `INSERT INTO login_attempts (bucket, failures, window_start, locked_until) VALUES (?1, 1, ?2, 0)
       ON CONFLICT (bucket) DO UPDATE SET
         failures = CASE WHEN ${fresh} THEN 1 ELSE failures + 1 END,
         window_start = CASE WHEN ${fresh} THEN ?2 ELSE window_start END,
         locked_until = CASE
           WHEN locked_until > ?2 THEN ?2 + ?5
           WHEN ${fresh} THEN 0
           WHEN failures + 1 > ?4 THEN ?2 + ?5
           ELSE 0 END
       RETURNING failures, locked_until`,
    )
    .bind(bucket, now, windowMs, max, cooldownMs)
    .first<Reservation>();
  return row ?? { failures: 1, locked_until: 0 };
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
  if (PUBLISHED_EXAMPLES.has(secret.trim().toLowerCase())) {
    throw new ApiError(
      503,
      "not_configured",
      "The server's APP_PASSPHRASE is an example from the README. Set your own passphrase as the secret.",
    );
  }
  const now = Date.now();
  const ipBucket = `ip:${clientIp(request)}`;
  // Forget throttle rows whose window and cooldown are both over, so the table can't grow
  // with every address an attacker uses (SEC-08). The global row is kept.
  await env.DB.prepare(
    "DELETE FROM login_attempts WHERE bucket != 'global' AND locked_until <= ?1 AND window_start <= ?2",
  )
    .bind(now, now - PER_IP_WINDOW_MS)
    .run();

  const ip = await reserveAttempt(env.DB, ipBucket, PER_IP_MAX, PER_IP_WINDOW_MS, PER_IP_COOLDOWN_MS, now);
  if (ip.failures > PER_IP_MAX || ip.locked_until > now) {
    throw new ApiError(429, "too_many_attempts", "Too many wrong passphrases from this network. Try again in 15 minutes.");
  }
  const global = await reserveAttempt(env.DB, "global", GLOBAL_MAX, GLOBAL_WINDOW_MS, GLOBAL_COOLDOWN_MS, now);
  // A global pause stops networks that have already guessed wrong, but a network on its first
  // attempt (the owner's phone, usually) still gets checked, so an attack spread over many
  // addresses can't lock the owner out (SEC-03). With a 16+ character passphrase, one guess per
  // new address is no real help to an attacker.
  if ((global.failures > GLOBAL_MAX || global.locked_until > now) && ip.failures > 1) {
    throw new ApiError(429, "too_many_attempts", "Sign-in is paused for a few minutes after many failed attempts.");
  }

  const body = await readJson<{ passphrase?: unknown }>(request);
  const candidate = typeof body.passphrase === "string" ? body.passphrase : "";
  if (!(await passphraseMatches(candidate, secret))) {
    // Already counted above.
    throw new ApiError(401, "wrong_passphrase", "That passphrase isn't right.");
  }

  const token = randomToken();
  const expires = now + SESSION_DAYS * DAY_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM login_attempts WHERE bucket = ?1").bind(ipBucket),
    // The reserved attempt wasn't a failure after all.
    env.DB.prepare("UPDATE login_attempts SET failures = MAX(failures - 1, 0) WHERE bucket = 'global'"),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?1").bind(now),
    env.DB.prepare(
      "INSERT INTO sessions (token_hash, created_at, expires_at, last_seen, passphrase_fp) VALUES (?1, ?2, ?3, ?2, ?4)",
    ).bind(hex(await sha256(token)), now, expires, await passphraseFingerprint(secret)),
  ]);
  return json({ ok: true }, 200, { "Set-Cookie": cookieHeader(token, SESSION_DAYS * 86_400) });
}

/** Returns true if the request carries a valid, unexpired session. Extends it when used. */
export async function hasValidSession(request: Request, env: Env): Promise<boolean> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return false;
  const now = Date.now();
  const hash = hex(await sha256(token));
  const row = await env.DB.prepare("SELECT expires_at, last_seen, passphrase_fp FROM sessions WHERE token_hash = ?1")
    .bind(hash)
    .first<{ expires_at: number; last_seen: number; passphrase_fp: string | null }>();
  if (!row || row.expires_at <= now) return false;
  // Signed in under a different passphrase: changing the secret signs every device out (SEC-06).
  if (row.passphrase_fp !== (await passphraseFingerprint(env.APP_PASSPHRASE ?? ""))) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(hash).run();
    return false;
  }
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
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if ((origin !== null && origin !== new URL(request.url).origin) || (origin === null && fetchSite === "cross-site")) {
    throw new ApiError(403, "cross_origin", "Requests from other websites aren't allowed.");
  }
}
