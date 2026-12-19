// Matches /api/* requests to handlers. Routes are added task by task.

import { ApiError, json } from "./http";

export const VERSION = "2.0.0";

export type Handler = (request: Request, env: Env, ctx: ExecutionContext, params: string[]) => Promise<Response>;

interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
}

const routes: Route[] = [
  {
    method: "GET",
    pattern: /^\/api\/health$/,
    handler: async (_request, env) => {
      // Touch the database so a missing or misconfigured D1 binding shows up here.
      const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      return json({ ok: true, version: VERSION, database: row?.ok === 1 });
    },
  },
];

export async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);
  let pathMatched = false;
  for (const route of routes) {
    const match = route.pattern.exec(pathname);
    if (!match) continue;
    pathMatched = true;
    if (route.method !== request.method) continue;
    return route.handler(request, env, ctx, match.slice(1));
  }
  if (pathMatched) throw new ApiError(405, "method_not_allowed", `${request.method} isn't allowed here.`);
  throw new ApiError(404, "not_found", "No such API route.");
}
