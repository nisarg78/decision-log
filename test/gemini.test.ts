// Task 5: the Gemini client, the AI gate, settings and model overrides.
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Gemini, openAi, retryAfterMs } from "../src/gemini";
import { api as rawApi, type CallOptions, call, signIn } from "./helpers";
import { installFakeGemini, rateLimit } from "./fake-gemini";

let cookie = "";
const api = (path: string, opts: CallOptions = {}) => rawApi(path, { ...opts, cookie });
let fake: ReturnType<typeof installFakeGemini> | null = null;
afterEach(() => {
  fake?.restore();
  fake = null;
});
beforeAll(async () => {
  cookie = await signIn();
});

const schema = { type: "OBJECT", properties: { impact_type: { type: "STRING" } } };

describe("the AI gate refuses before any network call", () => {
  it("for private decisions", async () => {
    fake = installFakeGemini();
    await expect(openAi(env, { isPrivate: true })).rejects.toMatchObject({ status: 403, code: "private" });
    expect(fake.calls).toHaveLength(0);
  });

  it("when AI is turned off in Settings", async () => {
    fake = installFakeGemini();
    expect((await api("/api/settings", { method: "PUT", body: { ai_enabled: false } })).status).toBe(200);
    await expect(openAi(env)).rejects.toMatchObject({ status: 503, code: "ai_disabled" });
    expect(fake.calls).toHaveLength(0);
    await api("/api/settings", { method: "PUT", body: { ai_enabled: true } });
  });

  it("when no API key is set", async () => {
    fake = installFakeGemini();
    await expect(openAi({ ...env, GEMINI_API_KEY: "" })).rejects.toMatchObject({ code: "ai_not_configured" });
    expect(fake.calls).toHaveLength(0);
  });
});

describe("requests", () => {
  it("sends JSON-schema requests to the configured model with the key in a header", async () => {
    fake = installFakeGemini();
    const g = await openAi(env);
    const out = await g.generateJson("fast", "sys", "prompt", schema);
    expect(out).toMatchObject({ impact_type: "haircut" });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.model).toBe("gemini-3.5-flash-lite");
    expect(fake.calls[0]!.body.generationConfig).toMatchObject({ responseMimeType: "application/json", responseSchema: schema });
    // The key travels in a header, never in the URL (REL-005).
    expect(fake.calls[0]!.headers.get("x-goog-api-key")).toBe("test-key");
    expect(fake.calls[0]!.url).not.toContain("test-key");
    expect(fake.calls[0]!.url).not.toMatch(/[?&]key=/);
  });

  it("retries a 429 exactly once, honouring Retry-After", async () => {
    fake = installFakeGemini({ queue: [rateLimit("0")] });
    const g = await openAi(env);
    await expect(g.generateJson("fast", "s", "p", schema)).resolves.toMatchObject({ impact_type: "haircut" });
    expect(fake.calls).toHaveLength(2);
  });

  it("gives up after the single retry", async () => {
    fake = installFakeGemini({ queue: [rateLimit("0"), rateLimit("0")] });
    const g = await openAi(env);
    await expect(g.generateJson("fast", "s", "p", schema)).rejects.toMatchObject({ status: 429, code: "ai_rate_limited" });
    expect(fake.calls).toHaveLength(2);
  });

  it("doesn't wait when Google asks for a long pause, and says how long", async () => {
    fake = installFakeGemini({
        queue: [rateLimit(null, JSON.stringify({ error: { details: [{ retryDelay: "30s" }] } }))],
    });
    const g = await openAi(env);
    await expect(g.generateJson("fast", "s", "p", schema)).rejects.toMatchObject({
      status: 429,
      message: expect.stringContaining("30 seconds"),
    });
    expect(fake.calls).toHaveLength(1);
  });

  it("turns server errors and timeouts into clear messages", async () => {
    fake = installFakeGemini({ queue: [() => Response.json({ error: { message: "model not found" } }, { status: 404 })] });
    const g = await openAi(env);
    await expect(g.generateJson("fast", "s", "p", schema)).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("model not found"),
    });
    const spy = globalThis.fetch as unknown as { mockImplementationOnce: (f: () => Promise<never>) => void };
    spy.mockImplementationOnce(() => Promise.reject(new DOMException("timed out", "TimeoutError")));
    await expect(g.generateJson("fast", "s", "p", schema)).rejects.toMatchObject({ status: 504, code: "ai_timeout" });
  });

  it("embeds with the embedding model and reports which model made the vector", async () => {
    fake = installFakeGemini();
    const g = await openAi(env);
    const { vector, model } = await g.embed("hello world decision");
    expect(model).toBe("gemini-embedding-2");
    expect(vector.length).toBeGreaterThan(0);
    expect(fake.calls[0]!.body.outputDimensionality).toBe(768);
  });

  it("streams chat text, skipping the model's thinking", async () => {
    fake = installFakeGemini({ streamPieces: ["Hello", " there", "!"] });
    const g = await openAi(env);
    const pieces: string[] = [];
    for await (const p of g.streamChat("balanced", "sys", [{ role: "user", text: "hi" }])) pieces.push(p);
    expect(pieces.join("")).toBe("Hello there!");
    expect(fake.calls[0]!.url).toContain(":streamGenerateContent?alt=sse");
  });

  it("lists models available to the key", async () => {
    fake = installFakeGemini();
    const models = await (await openAi(env)).listModels();
    expect(models[0]).toEqual({ id: "gemini-3.8-flash", display_name: "Gemini 3.8 Flash", methods: ["generateContent"] });
  });

  it("parses Retry-After in seconds or Google's retryDelay", () => {
    expect(retryAfterMs(new Response(null, { headers: { "Retry-After": "3" } }), "")).toBe(3000);
    expect(retryAfterMs(new Response(null), '{"retryDelay": "1.5s"}')).toBe(1500);
    expect(retryAfterMs(new Response(null), "")).toBe(2000);
  });
});

describe("settings and model overrides", () => {
  it("shows the active models from wrangler.jsonc by default", async () => {
    const r = await api("/api/settings");
    expect(r.body).toMatchObject({
      ai_enabled: true,
      default_tier: "balanced",
      gemini_key_configured: true,
      models: { fast: "gemini-3.5-flash-lite", balanced: "gemini-3.8-flash", deep: "gemini-4-carbon", embedding: "gemini-embedding-2" },
    });
  });

  it("lets a model be overridden in Settings, and the client uses it", async () => {
    let r = await api("/api/settings", { method: "PUT", body: { model_overrides: { deep: "gemini-4-neon", fast: "" } } });
    expect(r.status).toBe(200);
    expect(r.body.models.deep).toBe("gemini-4-neon");
    expect(r.body.models.fast).toBe("gemini-3.5-flash-lite");
    fake = installFakeGemini();
    await (await openAi(env)).generateJson("deep", "s", "p", schema);
    expect(fake.calls[0]!.model).toBe("gemini-4-neon");
    r = await api("/api/settings", { method: "PUT", body: { model_overrides: {} } });
    expect(r.body.models.deep).toBe("gemini-4-carbon");
  });

  it("rejects bad settings values", async () => {
    expect((await api("/api/settings", { method: "PUT", body: { ai_enabled: "yes" } })).status).toBe(400);
    expect((await api("/api/settings", { method: "PUT", body: { default_tier: "turbo" } })).status).toBe(400);
    expect((await api("/api/settings", { method: "PUT", body: { model_overrides: { deep: "../../evil" } } })).status).toBe(400);
    expect((await call("/api/settings", { cookie: null })).status).toBe(401);
  });

  it("keeps the key out of the URL", async () => {
    fake = installFakeGemini();
    await new Gemini("secret-key", { fast: "f", balanced: "b", deep: "d", embedding: "e" }, 768).generateJson("fast", "s", "p", schema);
    expect(fake.calls[0]!.url).not.toContain("secret-key");
  });
});
