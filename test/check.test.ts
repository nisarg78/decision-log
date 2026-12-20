// Task 14: POST /api/settings/check-gemini.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { api as rawApi, type CallOptions, signIn } from "./helpers";
import { installFakeGemini } from "./fake-gemini";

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

const listing = (ids: string[]) => () =>
  Response.json({ models: ids.map((id) => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: id.includes("embedding") ? ["embedContent"] : ["generateContent"] })) });

describe("check-gemini", () => {
  it("needs a session", async () => {
    fake = installFakeGemini();
    const r = await rawApi("/api/settings/check-gemini", { method: "POST", cookie: "" });
    expect(r.status).toBe(401);
    expect(fake.calls).toHaveLength(0);
  });

  it("lists models, marks active ids, and makes one tiny generate + embed call with no user data", async () => {
    const settings = (await api("/api/settings")).body as { models: Record<string, string> };
    const m = settings.models;
    fake = installFakeGemini({ queue: [listing([m.fast!, m.balanced!, m.deep!, m.embedding!, "some-other-model"])] });
    const r = await api("/api/settings/check-gemini", { method: "POST" });
    expect(r.status).toBe(200);
    const body = r.body as { ok: boolean; active: Record<string, { id: string; listed: boolean }>; generate: { ok: boolean; model: string }; embed: { ok: boolean }; available: { id: string }[] };
    expect(body.ok).toBe(true);
    expect(body.active.fast).toEqual({ id: m.fast, listed: true });
    expect(body.generate).toMatchObject({ ok: true, model: m.fast });
    expect(body.embed.ok).toBe(true);
    expect(body.available.map((a) => a.id)).toContain("some-other-model");
    expect(fake.calls.map((c) => c.kind)).toEqual(["models", "generate", "embed"]);
    expect(JSON.stringify(fake.calls.map((c) => c.body))).not.toMatch(/decision|phase/i);
  });

  it("flags an active model id that Google doesn't list", async () => {
    expect((await api("/api/settings", { method: "PUT", body: { model_overrides: { deep: "gemini-made-up-9" } } })).status).toBe(200);
    fake = installFakeGemini({ queue: [listing(["gemini-3.8-flash"])] });
    const body = (await api("/api/settings/check-gemini", { method: "POST" })).body as { ok: boolean; active: Record<string, { id: string; listed: boolean }> };
    expect(body.ok).toBe(false);
    expect(body.active.deep).toEqual({ id: "gemini-made-up-9", listed: false });
    await api("/api/settings", { method: "PUT", body: { model_overrides: { deep: "" } } });
  });

  it("reports a failing call instead of crashing", async () => {
    fake = installFakeGemini({ queue: [listing([]), () => Response.json({ error: { message: "API key not valid" } }, { status: 400 })] });
    const body = (await api("/api/settings/check-gemini", { method: "POST" })).body as { ok: boolean; generate: { ok: boolean; error: string } };
    expect(body.ok).toBe(false);
    expect(body.generate.ok).toBe(false);
    expect(body.generate.error).toContain("API key not valid");
  });

  it("makes no call when AI is turned off", async () => {
    await api("/api/settings", { method: "PUT", body: { ai_enabled: false } });
    fake = installFakeGemini();
    const r = await api("/api/settings/check-gemini", { method: "POST" });
    expect(r.status).toBe(503);
    expect(fake.calls).toHaveLength(0);
    await api("/api/settings", { method: "PUT", body: { ai_enabled: true } });
  });
});
