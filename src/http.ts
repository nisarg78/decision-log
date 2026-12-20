// Response helpers shared by every /api route.

/** Headers on every Worker-generated response. (`public/_headers` covers static files,
 *  but Cloudflare doesn't apply it to responses the Worker creates.) */
export const SECURITY_HEADERS: Record<string, string> = {
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...extra },
  });
}

/** An error the API reports to the app as `{ "error": message, "code": code }`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Extra fields for the JSON error body (e.g. the current copy on a conflict). */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    return json({ ...err.extra, error: err.message, code: err.code }, err.status);
  }
  console.error("unhandled error", err);
  return json({ error: "Something went wrong on the server.", code: "internal" }, 500);
}

/** Parse a JSON object body, turning bad input (including `null`, arrays and numbers) into a 400. */
export async function readJson<T>(request: Request): Promise<T> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ApiError(400, "bad_request", "The request body must be JSON.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "bad_request", "The request body must be a JSON object.");
  }
  return body as T;
}
