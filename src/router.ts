// Matches /api/* requests to handlers. Every route needs a signed-in session unless it is
// marked `open: true`.

import { checkSameOrigin, hasValidSession, login, logout } from "./auth";
import { chatRoutes } from "./chat";
import { checkRoutes } from "./check";
import { auditAfterComplete, coachRoutes, embedAfterLock } from "./coach";
import { decisionRoutes, setDecisionHooks } from "./decisions";
import { exportRoutes } from "./export";
import { ApiError, json } from "./http";
import { settingsRoutes } from "./settings";

export const VERSION = "2.0.0";

export type Handler = (request: Request, env: Env, ctx: ExecutionContext, params: string[]) => Promise<Response>;

export interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
  open?: boolean;
}

const coreRoutes: Route[] = [
  {
    method: "GET",
    pattern: /^\/api\/health$/,
    open: true,
    handler: async (_request, env) => {
      // Touch the database so a missing or misconfigured D1 binding shows up here.
      const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      return json({ ok: true, version: VERSION, database: row?.ok === 1 });
    },
  },
  { method: "POST", pattern: /^\/api\/auth\/login$/, open: true, handler: (request, env) => login(request, env) },
  { method: "POST", pattern: /^\/api\/auth\/logout$/, open: true, handler: (request, env) => logout(request, env) },
  {
    method: "GET",
    pattern: /^\/api\/auth\/session$/,
    open: true,
    handler: async (request, env) => json({ authenticated: await hasValidSession(request, env) }),
  },
];

const routes: Route[] = [...coreRoutes, ...decisionRoutes, ...coachRoutes, ...chatRoutes, ...exportRoutes, ...settingsRoutes, ...checkRoutes];

// The AI audit after completing a review, and the embedding stored after locking.
setDecisionHooks({ afterComplete: auditAfterComplete, afterLock: embedAfterLock });

export async function handleApi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  checkSameOrigin(request);
  const { pathname } = new URL(request.url);
  let pathMatched = false;
  for (const route of routes) {
    const match = route.pattern.exec(pathname);
    if (!match) continue;
    pathMatched = true;
    if (route.method !== request.method) continue;
    if (!route.open && !(await hasValidSession(request, env))) {
      throw new ApiError(401, "signed_out", "Please sign in.");
    }
    return route.handler(request, env, ctx, match.slice(1));
  }
  // Don't reveal which routes exist to someone who isn't signed in.
  if (!(await hasValidSession(request, env))) throw new ApiError(401, "signed_out", "Please sign in.");
  if (pathMatched) throw new ApiError(405, "method_not_allowed", `${request.method} isn't allowed here.`);
  throw new ApiError(404, "not_found", "No such API route.");
}
