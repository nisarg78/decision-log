// App settings kept in D1: AI on/off, default chat speed, and optional model overrides.
// Model IDs default to wrangler.jsonc "vars"; an override saved in Settings wins.

import { nowIso } from "./db";
import { ApiError, json, readJson } from "./http";
import type { Route } from "./router";

export type Tier = "fast" | "balanced" | "deep";
export const TIERS: Tier[] = ["fast", "balanced", "deep"];

export interface Models {
  fast: string;
  balanced: string;
  deep: string;
  embedding: string;
}

export interface Settings {
  ai_enabled: boolean;
  default_tier: Tier;
  model_overrides: Partial<Models>;
}

const DEFAULTS: Settings = { ai_enabled: true, default_tier: "balanced", model_overrides: {} };
const MODEL_ID = /^[a-z0-9][a-z0-9.\-_]{1,80}$/;

export function configuredModels(env: Env): Models {
  return {
    fast: env.GEMINI_MODEL_FAST,
    balanced: env.GEMINI_MODEL_BALANCED,
    deep: env.GEMINI_MODEL_DEEP,
    embedding: env.GEMINI_EMBEDDING_MODEL,
  };
}

export async function loadSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  const s: Settings = { ...DEFAULTS, model_overrides: {} };
  for (const { key, value } of results) {
    let v: unknown;
    try {
      v = JSON.parse(value);
    } catch {
      continue;
    }
    if (key === "ai_enabled" && typeof v === "boolean") s.ai_enabled = v;
    else if (key === "default_tier" && TIERS.includes(v as Tier)) s.default_tier = v as Tier;
    else if (key === "model_overrides" && v && typeof v === "object") {
      for (const k of ["fast", "balanced", "deep", "embedding"] as const) {
        const id = (v as Record<string, unknown>)[k];
        if (typeof id === "string" && MODEL_ID.test(id)) s.model_overrides[k] = id;
      }
    }
  }
  return s;
}

export function activeModels(env: Env, s: Settings): Models {
  return { ...configuredModels(env), ...s.model_overrides };
}

async function save(db: D1Database, key: string, value: unknown): Promise<void> {
  await db
    .prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3",
    )
    .bind(key, JSON.stringify(value), nowIso())
    .run();
}

function view(env: Env, s: Settings) {
  return {
    ai_enabled: s.ai_enabled,
    default_tier: s.default_tier,
    gemini_key_configured: Boolean(env.GEMINI_API_KEY),
    models: activeModels(env, s),
    model_defaults: configuredModels(env),
    model_overrides: s.model_overrides,
  };
}

async function getSettings(_r: Request, env: Env): Promise<Response> {
  return json(view(env, await loadSettings(env.DB)));
}

async function putSettings(request: Request, env: Env): Promise<Response> {
  const body = await readJson<Record<string, unknown>>(request);
  if (body.ai_enabled !== undefined) {
    if (typeof body.ai_enabled !== "boolean") throw new ApiError(400, "bad_request", "ai_enabled must be true or false.");
    await save(env.DB, "ai_enabled", body.ai_enabled);
  }
  if (body.default_tier !== undefined) {
    if (!TIERS.includes(body.default_tier as Tier)) throw new ApiError(400, "bad_request", "default_tier must be fast, balanced or deep.");
    await save(env.DB, "default_tier", body.default_tier);
  }
  if (body.model_overrides !== undefined) {
    const raw = body.model_overrides;
    if (!raw || typeof raw !== "object") throw new ApiError(400, "bad_request", "model_overrides must be an object.");
    const clean: Partial<Models> = {};
    for (const k of ["fast", "balanced", "deep", "embedding"] as const) {
      const v = (raw as Record<string, unknown>)[k];
      if (v === undefined || v === null || v === "") continue; // empty = use the default
      if (typeof v !== "string" || !MODEL_ID.test(v.trim())) {
        throw new ApiError(400, "bad_request", `"${String(v)}" doesn't look like a Gemini model id.`);
      }
      clean[k] = v.trim();
    }
    await save(env.DB, "model_overrides", clean);
  }
  return json(view(env, await loadSettings(env.DB)));
}

export const settingsRoutes: Route[] = [
  { method: "GET", pattern: /^\/api\/settings$/, handler: (r, e) => getSettings(r, e) },
  { method: "PUT", pattern: /^\/api\/settings$/, handler: (r, e) => putSettings(r, e) },
];
