import { exports } from "cloudflare:workers";

export const PASSPHRASE = "correct horse battery staple test passphrase";
export const ORIGIN = "https://decision-log.test";

export interface CallOptions {
  method?: string;
  body?: unknown;
  ip?: string;
  cookie?: string | null;
  origin?: string | null;
  headers?: Record<string, string>;
}

export async function call(path: string, opts: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { "CF-Connecting-IP": opts.ip ?? "203.0.113.1", ...opts.headers };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  return exports.default.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
}

/** Sign in and return the session cookie ("dl_session=..."). */
export async function signIn(ip = "203.0.113.50"): Promise<string> {
  const res = await call("/api/auth/login", { body: { passphrase: PASSPHRASE }, ip });
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
  const setCookie = res.headers.get("Set-Cookie") ?? "";
  return setCookie.split(";")[0] ?? "";
}

/** Call the API as a signed-in user. */
export async function api(path: string, opts: CallOptions & { cookie: string }): Promise<{ status: number; body: any }> {
  const res = await call(path, opts);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
