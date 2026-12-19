// Task 7: "Ask Gemini" chat: threads, streamed replies saved via waitUntil, and private-safe history.
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { historyContext } from "../src/chat";
import { api as rawApi, type CallOptions, call, signIn } from "./helpers";
import { installFakeGemini } from "./fake-gemini";

let cookie = "";
const api = (path: string, opts: CallOptions = {}) => rawApi(path, { ...opts, cookie });
let fake: ReturnType<typeof installFakeGemini> | null = null;
afterEach(() => {
  fake?.restore();
  fake = null;
});

async function waitFor<T>(fn: () => Promise<T | null | undefined>, ms = 2000): Promise<T | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
}

function parseSse(text: string): { event: string; data: any }[] {
  return text
    .split("\n\n")
    .filter((b) => b.trim())
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? "";
      const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? "null");
      return { event, data };
    });
}

async function send(threadId: string, body: Record<string, unknown>) {
  return call(`/api/chat/threads/${threadId}/messages`, { body, cookie });
}

beforeAll(async () => {
  cookie = await signIn();
  // History: one public completed decision with a wisdom rule, one private one.
  const now = new Date().toISOString();
  const p1 = (s: string) =>
    JSON.stringify({ decision_statement: s, options_considered: ["Move teams", "Stay"], chosen_option: "Move teams", reasoning_and_evidence: "Growth.", assumptions: [], success_criteria: "", downside_or_regret_check: "", custom_questions: [], review_date: "2027-01-01" });
  const p2 = JSON.stringify({ actual_outcome: "Went fine.", assumption_audit: [], blind_spots: "x", process_improvements: "x", would_decide_again: true, would_decide_again_note: "" });
  for (const [id, title, priv, rule] of [
    ["11111111-1111-1111-1111-111111111111", "Public team move", 0, "Ask about runway before switching teams."],
    ["22222222-2222-2222-2222-222222222222", "SECRET health choice", 1, "SECRET rule that must never leave."],
  ] as const) {
    await env.DB.prepare("INSERT INTO decisions (id, title, is_private, created_at, updated_at, phase_1_json) VALUES (?1, ?2, ?3, ?4, ?4, ?5)")
      .bind(id, title, priv, now, p1(`${title}: move teams at work`))
      .run();
    await env.DB.prepare("UPDATE decisions SET status = 'LOCKED', locked_at = ?2, review_date = '2027-01-01' WHERE id = ?1").bind(id, now).run();
    await env.DB.prepare("UPDATE decisions SET status = 'PENDING_REVIEW' WHERE id = ?1").bind(id).run();
    await env.DB.prepare("UPDATE decisions SET status = 'COMPLETED', phase_2_json = ?2, completed_at = ?3 WHERE id = ?1").bind(id, p2, now).run();
    await env.DB.prepare("UPDATE decisions SET wisdom_rule = ?2 WHERE id = ?1").bind(id, rule).run();
  }
});

describe("threads", () => {
  it("creates, lists, renames and deletes chats (messages go with them)", async () => {
    let r = await api("/api/chat/threads", { body: {} });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ title: "New chat", model_tier: "balanced", use_history: false });
    const id = r.body.id;
    r = await api(`/api/chat/threads/${id}`, { method: "PUT", body: { title: "Renamed", model_tier: "deep", use_history: true } });
    expect(r.body).toMatchObject({ title: "Renamed", model_tier: "deep", use_history: true });
    expect((await api("/api/chat/threads")).body.some((t: { id: string }) => t.id === id)).toBe(true);
    await env.DB.prepare("INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES ('mx', ?1, 'user', 'q', 'now')").bind(id).run();
    expect((await api(`/api/chat/threads/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await api(`/api/chat/threads/${id}`)).status).toBe(404);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE thread_id = ?1").bind(id).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("validates input", async () => {
    const { body: t } = await api("/api/chat/threads", { body: {} });
    expect((await send(t.id, { content: "   " })).status).toBe(422);
    expect((await send(t.id, { content: "x".repeat(8001) })).status).toBe(400);
    expect((await send(t.id, { content: "hi", model_tier: "turbo" })).status).toBe(400);
    expect((await send(crypto.randomUUID(), { content: "hi" })).status).toBe(404);
    expect((await call("/api/chat/threads", { cookie: null })).status).toBe(401);
  });
});

describe("streaming replies", () => {
  it("streams the reply and saves both messages, naming the chat from the first question", async () => {
    fake = installFakeGemini({ streamPieces: ["Hello", " there", "!"] });
    const { body: t } = await api("/api/chat/threads", { body: {} });
    const res = await send(t.id, { content: "What is a good way to plan a week?" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");
    const events = parseSse(await res.text());
    expect(events.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toBe("Hello there!");
    expect(events.at(-1)).toMatchObject({ event: "done", data: { model: "gemini-3.8-flash" } });
    const thread = await waitFor(async () => {
      const r = await api(`/api/chat/threads/${t.id}`);
      return r.body.messages.length === 2 ? r.body : null;
    });
    expect(thread.title).toBe("What is a good way to plan a week?");
    expect(thread.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ["user", "What is a good way to plan a week?"],
      ["model", "Hello there!"],
    ]);
  });

  it("saves the complete reply even if the app closes mid-stream", async () => {
    fake = installFakeGemini({ streamPieces: ["Part one.", " Part two.", " Part three."] });
    const { body: t } = await api("/api/chat/threads", { body: {} });
    const res = await send(t.id, { content: "Tell me three things" });
    const reader = res.body!.getReader();
    await reader.read(); // first chunk only
    await reader.cancel(); // the user closed the app
    const saved = await waitFor(() =>
      env.DB.prepare("SELECT content FROM chat_messages WHERE thread_id = ?1 AND role = 'model'").bind(t.id).first<{ content: string }>(),
    );
    expect(saved?.content).toBe("Part one. Part two. Part three.");
  });

  it("sends earlier turns as context and uses the chosen speed", async () => {
    fake = installFakeGemini({ streamPieces: ["ok"] });
    const { body: t } = await api("/api/chat/threads", { body: { model_tier: "fast" } });
    await (await send(t.id, { content: "First question" })).text();
    await waitFor(async () => ((await api(`/api/chat/threads/${t.id}`)).body.messages.length === 2 ? true : null));
    await (await send(t.id, { content: "Follow-up", model_tier: "deep" })).text();
    const last = fake.calls.at(-1)!;
    expect(last.model).toBe("gemini-4-carbon");
    expect(last.body.contents.map((c: { role: string; parts: { text: string }[] }) => [c.role, c.parts[0]!.text])).toEqual([
      ["user", "First question"],
      ["model", "ok"],
      ["user", "Follow-up"],
    ]);
    expect(fake.calls[0]!.model).toBe("gemini-3.5-flash-lite");
  });

  it("reports a Gemini failure as an error event and keeps the question", async () => {
    fake = installFakeGemini({ queue: [() => Response.json({ error: { message: "quota exhausted" } }, { status: 500 })] });
    const { body: t } = await api("/api/chat/threads", { body: {} });
    const events = parseSse(await (await send(t.id, { content: "Will this fail?" })).text());
    expect(events.at(-1)?.event).toBe("error");
    expect(events.at(-1)?.data.error).toContain("quota exhausted");
    const r = await api(`/api/chat/threads/${t.id}`);
    expect(r.body.messages.map((m: { role: string }) => m.role)).toEqual(["user"]);
  });
});

describe("use my decision history", () => {
  it("adds non-private wisdom and decisions, and never private ones", async () => {
    fake = installFakeGemini({ streamPieces: ["grounded"] });
    const { body: t } = await api("/api/chat/threads", { body: { use_history: true } });
    await (await send(t.id, { content: "Should I move teams at work?" })).text();
    const prompt = JSON.stringify(fake.calls[0]!.body.contents);
    expect(prompt).toContain("<my_history>");
    expect(prompt).toContain("Ask about runway before switching teams.");
    expect(prompt).toContain("Public team move");
    expect(prompt).not.toContain("SECRET");
  });

  it("sends no history when the toggle is off", async () => {
    fake = installFakeGemini({ streamPieces: ["plain"] });
    const { body: t } = await api("/api/chat/threads", { body: { use_history: false } });
    await (await send(t.id, { content: "Should I move teams at work?" })).text();
    // (The system prompt explains the tag; the conversation itself must not contain a history block.)
    expect(JSON.stringify(fake.calls[0]!.body.contents)).not.toContain("<my_history>");
  });

  it("builds history from the database without private rows", async () => {
    const ctx = await historyContext(env.DB, "move teams at work");
    expect(ctx).toContain("Public team move");
    expect(ctx).not.toContain("SECRET");
  });
});

describe("AI unavailable", () => {
  it("refuses before saving anything when AI is off, with zero Gemini calls", async () => {
    fake = installFakeGemini();
    await api("/api/settings", { method: "PUT", body: { ai_enabled: false } });
    const { body: t } = await api("/api/chat/threads", { body: {} });
    const res = await send(t.id, { content: "Anyone there?" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("ai_disabled");
    expect((await api(`/api/chat/threads/${t.id}`)).body.messages).toEqual([]);
    expect(fake.calls).toEqual([]);
    await api("/api/settings", { method: "PUT", body: { ai_enabled: true } });
  });
});
