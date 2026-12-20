// Calls the Worker API. Sends the session cookie automatically and the phone's local date
// (X-Local-Date) so review dates follow your time zone.
import { localToday } from "./util.js";

export class ApiError extends Error {
  constructor(status, code, message, data = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.offline = code === "offline";
    /** The full error body, e.g. the newer copy that came with a "stale" conflict. */
    this.data = data;
  }
}

export async function request(method, path, body, { raw = false } = {}) {
  const headers = { "X-Local-Date": localToday() };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "offline", "You're offline, or the server can't be reached.");
  }
  if (raw && res.ok) return res;
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    const err = new ApiError(res.status, data?.code ?? "error", data?.error ?? `The server answered ${res.status}.`, data);
    if (res.status === 401 && data?.code === "signed_out") window.dispatchEvent(new CustomEvent("signed-out"));
    throw err;
  }
  return data;
}

export const api = {
  get: (p) => request("GET", p),
  post: (p, b = {}) => request("POST", p, b),
  put: (p, b) => request("PUT", p, b),
  del: (p) => request("DELETE", p),
};
