// Decision Log Worker entry point.
//
// Static files in ./public are served by Cloudflare directly. Only /api/* reaches this
// code (see "run_worker_first" in wrangler.jsonc). This file may only export handlers.

import { errorResponse } from "./http";
import { handleApi } from "./router";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, ctx);
      } catch (err) {
        return errorResponse(err);
      }
    }
    // Anything else that reached the Worker is a static file request with no match.
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
