// "Test Gemini & list models": checks the key, lists the models Google offers this key, says
// whether each active model id is among them, and makes one tiny call to the fast model and one
// to the embedding model. Sends no decision or chat data. Respects the "AI off" switch.
import { ApiError, json } from "./http";
import { openAi } from "./gemini";
import type { Route } from "./router";
import type { Models } from "./settings";

interface Probe {
  ok: boolean;
  model: string;
  ms: number;
  error?: string;
}

async function timed(model: string, fn: () => Promise<unknown>): Promise<Probe> {
  const start = Date.now();
  try {
    await fn();
    return { ok: true, model, ms: Date.now() - start };
  } catch (e) {
    return { ok: false, model, ms: Date.now() - start, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function checkGemini(env: Env) {
  const ai = await openAi(env); // 503 when AI is off or no key, before any network call
  const models = ai.models as Models;
  let available: { id: string; display_name: string; methods: string[] }[] = [];
  let listError: string | null = null;
  try {
    available = await ai.listModels();
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) throw e;
    listError = e instanceof Error ? e.message : String(e);
  }
  const ids = new Set(available.map((m) => m.id));
  const active = Object.fromEntries(
    (Object.keys(models) as (keyof Models)[]).map((k) => [k, { id: models[k], listed: listError ? null : ids.has(models[k]) }]),
  );
  const generate = await timed(models.fast, () =>
    ai.generateJson("fast", "Reply with JSON only.", "Say ok.", { type: "OBJECT", properties: { reply: { type: "STRING" } }, required: ["reply"] }, 0),
  );
  const embed = await timed(models.embedding, () => ai.embed("ping"));
  return {
    ok: !listError && generate.ok && embed.ok && Object.values(active).every((a) => a.listed !== false),
    active,
    generate,
    embed,
    list_error: listError,
    available: available
      .filter((m) => m.methods.some((x) => x === "generateContent" || x === "embedContent"))
      .map((m) => ({ id: m.id, display_name: m.display_name, methods: m.methods })),
  };
}

export const checkRoutes: Route[] = [
  { method: "POST", pattern: /^\/api\/settings\/check-gemini$/, handler: async (_r, env) => json(await checkGemini(env)) },
];
