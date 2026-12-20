// chaos-qa: adversarial API checks (races, boundaries, upstream failures).
// Run: npx vitest run audit/chaos
// Each test logs a "CHAOS:" line with what it observed so the output doubles as evidence.
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { importData } from "../../src/export";
import { api as rawApi, type CallOptions, call, signIn } from "../../test/helpers";
import { installFakeGemini, rateLimit } from "../../test/fake-gemini";

let cookie = "";
const api = (path: string, opts: CallOptions = {}) => rawApi(path, { ...opts, cookie });
let fake: ReturnType<typeof installFakeGemini> | null = null;
afterEach(() => {
  fake?.restore();
  fake = null;
});
const log = (...a: unknown[]) => console.log("CHAOS:", ...a);

function inDays(n: number): string {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}
function phase1(reasoning = "Two projects went well.") {
  return {
    decision_statement: "Move to design or stay",
    options_considered: ["Move", "Stay"],
    chosen_option: "Move",
    reasoning_and_evidence: reasoning,
    assumptions: ["Lead stays"],
    success_criteria: "Ship a design.",
    downside_or_regret_check: "Lose seniority.",
    custom_questions: [],
    review_date: inDays(90),
  };
}
const phase2 = {
  actual_outcome: "Shipped it.",
  assumption_audit: [{ assumption: "Lead stays", held: true, note: "" }],
  blind_spots: "nothing",
  process_improvements: "Ask earlier.",
  would_decide_again: true,
  would_decide_again_note: "",
};

async function draft(title = "chaos"): Promise<string> {
  const r = await api("/api/decisions", { body: { title } });
  expect(r.status).toBe(201);
  const p = await api(`/api/decisions/${r.body.id}/draft`, { method: "PUT", body: { phase1: phase1() } });
  expect(p.status).toBe(200);
  return r.body.id;
}
async function pending(title = "chaos pending"): Promise<string> {
  const id = await draft(title);
  expect((await api(`/api/decisions/${id}/lock`, { method: "POST" })).status).toBe(200);
  expect((await api(`/api/decisions/${id}/start-review`, { method: "POST" })).status).toBe(200);
  return id;
}

beforeAll(async () => {
  cookie = await signIn();
});

// ---------------------------------------------------------------- races
describe("races", () => {
  it("PUT draft racing POST lock: is a 200 PUT ever silently discarded?", async () => {
    fake = installFakeGemini();
    const outcomes: Record<string, number> = {};
    let lost = 0;
    for (let i = 0; i < 25; i++) {
      const id = await draft(`race ${i}`);
      const newText = `EDIT-${i} written right before locking`;
      const [put, lock] = await Promise.all([
        api(`/api/decisions/${id}/draft`, { method: "PUT", body: { phase1: phase1(newText) } }),
        api(`/api/decisions/${id}/lock`, { method: "POST" }),
      ]);
      const final = (await api(`/api/decisions/${id}`)).body;
      const key = `put=${put.status} lock=${lock.status} lockedText=${final.phase1.reasoning_and_evidence === newText ? "NEW" : "OLD"}`;
      outcomes[key] = (outcomes[key] ?? 0) + 1;
      if (put.status === 200 && final.status === "LOCKED" && final.phase1.reasoning_and_evidence !== newText) lost++;
    }
    log("PUT vs lock outcomes", JSON.stringify(outcomes), "lost 200-acknowledged edits:", lost);
    expect(Object.keys(outcomes).length).toBeGreaterThan(0);
  });

  it("POST lock racing PUT draft (lock sent first)", async () => {
    fake = installFakeGemini();
    const outcomes: Record<string, number> = {};
    for (let i = 0; i < 25; i++) {
      const id = await draft(`race rev ${i}`);
      const newText = `EDIT-${i}`;
      const [lock, put] = await Promise.all([
        api(`/api/decisions/${id}/lock`, { method: "POST" }),
        api(`/api/decisions/${id}/draft`, { method: "PUT", body: { phase1: phase1(newText) } }),
      ]);
      const final = (await api(`/api/decisions/${id}`)).body;
      const key = `lock=${lock.status} put=${put.status} lockedText=${final.phase1.reasoning_and_evidence === newText ? "NEW" : "OLD"}`;
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    }
    log("lock-first vs PUT outcomes", JSON.stringify(outcomes));
  });

  it("double lock (Promise.all): how many 200s, how many embedding calls?", async () => {
    fake = installFakeGemini();
    let both = 0;
    for (let i = 0; i < 10; i++) {
      const id = await draft(`double lock ${i}`);
      const before = fake.calls.filter((c) => c.kind === "embed").length;
      const rs = await Promise.all([1, 2].map(() => api(`/api/decisions/${id}/lock`, { method: "POST" })));
      await new Promise((r) => setTimeout(r, 100));
      const embeds = fake.calls.filter((c) => c.kind === "embed").length - before;
      if (rs.every((r) => r.status === 200)) both++;
      if (i === 0) log("double lock statuses", rs.map((r) => r.status), "embed calls", embeds);
    }
    log(`double lock: both requests returned 200 in ${both}/10 runs`);
  });

  it("double complete (Promise.all): how many 200s, how many AI audits?", async () => {
    fake = installFakeGemini();
    let both = 0;
    let audits = 0;
    for (let i = 0; i < 10; i++) {
      const id = await pending(`double complete ${i}`);
      const before = fake.calls.filter((c) => c.kind === "generate").length;
      const rs = await Promise.all([1, 2].map(() => api(`/api/decisions/${id}/complete`, { body: { phase2 } })));
      audits += fake.calls.filter((c) => c.kind === "generate").length - before;
      if (rs.every((r) => r.status === 200)) both++;
      if (i === 0) log("double complete statuses", rs.map((r) => `${r.status} ${r.body?.error ?? ""}`));
    }
    log(`double complete: both 200 in ${both}/10 runs; Gemini audit calls for 10 decisions: ${audits}`);
  });

  it("two concurrent restores of the same backup never duplicate rows", async () => {
    const id = await draft("restore twice");
    const all = (await api("/api/export")).body;
    const file = { ...all, decisions: all.decisions.filter((d: { id: string }) => d.id === id) };
    // a fresh database (DB2) restored twice at once
    const [a, b] = await Promise.all([importData(env.DB2, file), importData(env.DB2, file)]);
    const n = await env.DB2.prepare("SELECT COUNT(*) AS n FROM decisions WHERE id = ?1").bind(id).first<{ n: number }>();
    log("concurrent restore imported", a.imported.decisions, b.imported.decisions, "rows for id:", n?.n);
    expect(n?.n).toBe(1);
    expect(a.imported.decisions + b.imported.decisions).toBe(file.decisions.length);
  });
});

// ---------------------------------------------------------------- inputs
describe("nasty inputs", () => {
  it("a JSON `null` body gives 500 internal on several routes", async () => {
    const id = await draft("null body");
    const { body: t } = await api("/api/chat/threads", { body: {} });
    const routes: [string, string][] = [
      ["POST", "/api/decisions"],
      ["PUT", `/api/decisions/${id}/draft`],
      ["PUT", `/api/decisions/${id}/privacy`],
      ["POST", `/api/decisions/${id}/structure`],
      ["POST", "/api/chat/threads"],
      ["PUT", `/api/chat/threads/${t.id}`],
      ["POST", `/api/chat/threads/${t.id}/messages`],
      ["PUT", "/api/settings"],
      ["POST", "/api/import"],
    ];
    const out: string[] = [];
    for (const [method, path] of routes) {
      const r = await exportsFetch(method, path, "null");
      out.push(`${method} ${path.replace(/[0-9a-f-]{36}/, ":id")} -> ${r.status} ${r.code}`);
    }
    log("null body:\n  " + out.join("\n  "));
    expect(out.some((l) => l.includes("500"))).toBe(true);
  });

  it("PUT /draft with only a title wipes every Phase 1 answer", async () => {
    const id = await draft("wipe");
    const r = await api(`/api/decisions/${id}/draft`, { method: "PUT", body: { title: "renamed only" } });
    log("title-only PUT ->", r.status, "statement now:", JSON.stringify(r.body.phase1.decision_statement), "options:", JSON.stringify(r.body.phase1.options_considered));
    expect(r.body.phase1.decision_statement).toBe("");
  });

  it("phase1 given as a string is accepted and also wipes the draft", async () => {
    const id = await draft("wipe2");
    const r = await api(`/api/decisions/${id}/draft`, { method: "PUT", body: { phase1: "oops" } });
    log("phase1:'oops' ->", r.status, "reasoning now:", JSON.stringify(r.body.phase1?.reasoning_and_evidence));
  });

  it("title of 150 emoji: accepted on create, but restore from backup drops it", async () => {
    const title = "😀".repeat(150); // 150 code points, 300 UTF-16 units
    const r = await api("/api/decisions", { body: { title } });
    log("create 150-emoji title ->", r.status);
    expect(r.status).toBe(201);
    const file = (await api("/api/export")).body;
    const mine = { ...file, decisions: file.decisions.filter((d: { id: string }) => d.id === r.body.id), chat_threads: [], chat_messages: [], settings: [] };
    const res = await importData(env.DB2, mine);
    log("restore of that backup ->", JSON.stringify(res));
    expect(res.imported.decisions).toBe(0);
  });

  it("restored draft with a long description can never be saved again", async () => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const file = {
      format: "decision-log-export",
      version: 1,
      decisions: [{ id, title: "imported", description: "d".repeat(20_000), status: "DRAFT", created_at: now, updated_at: now, phase1: phase1(), is_private: false }],
      chat_threads: [],
      chat_messages: [],
      settings: [],
    };
    const imp = await api("/api/import", { body: file });
    log("import with 20,000-char description ->", imp.status, JSON.stringify(imp.body.imported));
    const d = (await api(`/api/decisions/${id}`)).body;
    // What the app sends on every autosave: the full title + description + phase1.
    const put = await api(`/api/decisions/${id}/draft`, { method: "PUT", body: { title: d.title, description: d.description, phase1: d.phase1 } });
    log("autosave of that draft ->", put.status, put.body.error);
    expect(put.status).toBe(400);
  });

  it("import accepts unbounded chat message content", async () => {
    const tid = crypto.randomUUID();
    const now = new Date().toISOString();
    const file = {
      format: "decision-log-export",
      version: 1,
      decisions: [],
      chat_threads: [{ id: tid, title: "big", model_tier: "fast", use_history: 0, created_at: now, updated_at: now }],
      chat_messages: [{ id: crypto.randomUUID(), thread_id: tid, role: "user", content: "x".repeat(2_000_000), created_at: now }],
      settings: [],
    };
    const r = await api("/api/import", { body: file });
    const row = await env.DB.prepare("SELECT length(content) AS n FROM chat_messages WHERE thread_id = ?1").bind(tid).first<{ n: number }>();
    log("import 2,000,000-char chat message ->", r.status, "stored length", row?.n, "(MAX_MESSAGE for new messages is 8000)");
  });

  it("deeply nested JSON and >50 decisions are refused cleanly", async () => {
    const deep = `{"format":"decision-log-export","version":1,"decisions":${"[".repeat(200_000)}${"]".repeat(200_000)}}`;
    const r1 = await exportsFetch("POST", "/api/import", deep);
    const many = { format: "decision-log-export", version: 1, decisions: Array.from({ length: 51 }, () => ({})) };
    const r2 = await api("/api/import", { body: many });
    const huge = JSON.stringify({ format: "decision-log-export", version: 1, decisions: [], pad: "p".repeat(10_000_000) });
    const r3 = await exportsFetch("POST", "/api/import", huge);
    log("deep nesting ->", r1.status, r1.code, "| 51 decisions ->", r2.status, r2.body.code, "| 10 MB body ->", r3.status, r3.code);
    expect(r1.status).toBeLessThan(500);
    expect(r2.status).toBe(413);
  });

  it("special characters round-trip byte-for-byte", async () => {
    const weird = "a\u0000b\u200bc\u202eRTL\u202c עברית 🧪 ‍👩‍👩‍👧 \ud83d"; // includes a lone surrogate
    const r = await api("/api/decisions", { body: { title: "weird", description: weird } });
    const back = (await api(`/api/decisions/${r.body.id}`)).body.description;
    log("weird chars stored ->", r.status, "equal:", back === weird, "len", weird.length, back.length, JSON.stringify(back));
  });

  it("X-Local-Date window: +1 day trusted, +2 or malformed falls back to UTC", async () => {
    const utc = new Date().toISOString().slice(0, 10);
    const id = await draft("tz");
    await api(`/api/decisions/${id}/draft`, { method: "PUT", body: { phase1: { ...phase1(), review_date: inDays(1) } } });
    const results: string[] = [];
    for (const h of [inDays(1), inDays(2), "garbage", "2026-02-30", "", "9999-12-31", inDays(-1)]) {
      const res = await call(`/api/decisions/${id}/lock`, { method: "POST", cookie, headers: { "X-Local-Date": h } });
      const b = (await res.json()) as { error?: string };
      results.push(`X-Local-Date=${JSON.stringify(h)} -> ${res.status}${b.error ? " " + b.error.slice(0, 45) : ""}`);
      if (res.status === 200) break;
    }
    log(`utc=${utc} review=${inDays(1)}\n  ` + results.join("\n  "));
  });
});

// ---------------------------------------------------------------- upstream
describe("upstream failures", () => {
  it("complete succeeds with audit_error for every upstream failure mode", async () => {
    const modes: [string, () => Response][] = [
      ["500", () => Response.json({ error: { message: "boom" } }, { status: 500 })],
      ["503 html", () => new Response("<html>down</html>", { status: 503 })],
      ["429 retry-after 30", rateLimit("30")],
      ["truncated json", () => new Response('{"candidates":[{"content":', { status: 200 })],
      ["empty candidates", () => Response.json({ candidates: [] })],
      ["text not json", () => Response.json({ candidates: [{ content: { parts: [{ text: "Sure! no json" }] } }] })],
    ];
    for (const [name, reply] of modes) {
      fake = installFakeGemini();
      const id = await pending(`upstream ${name}`);
      await new Promise((r) => setTimeout(r, 100)); // let the after-lock embedding finish
      fake.restore();
      fake = installFakeGemini({ queue: [reply] });
      const r = await api(`/api/decisions/${id}/complete`, { body: { phase2 } });
      log(`complete with upstream ${name} -> ${r.status} status=${r.body.decision?.status} audit_error=${JSON.stringify(r.body.audit_error)}`);
      expect(r.status).toBe(200);
      fake.restore();
    }
  });

  it("truncated upstream JSON on a coach route gives a generic 500 instead of ai_error", async () => {
    fake = installFakeGemini({ queue: [() => new Response('{"candidates":[{"content":', { status: 200 })] });
    const id = await draft("truncated triage");
    const r = await api(`/api/decisions/${id}/triage`, { method: "POST" });
    log("triage with truncated upstream body ->", r.status, r.body.code, JSON.stringify(r.body.error));
  });

  it("429 without Retry-After retries once after 2 s; twice 429 gives ai_rate_limited", async () => {
    fake = installFakeGemini({ queue: [rateLimit(null), rateLimit(null)] });
    const id = await draft("429");
    const t0 = Date.now();
    const r = await api(`/api/decisions/${id}/triage`, { method: "POST" });
    log("triage with 429,429 ->", r.status, r.body.code, r.body.error, `${Date.now() - t0} ms`);
  });

  it("chat stream dropped mid-way saves the partial reply with a marker", async () => {
    fake = installFakeGemini({
      queue: [
        () => {
          const enc = new TextEncoder();
          let n = 0;
          const body = new ReadableStream({
            pull(c) {
              if (n++ === 0) c.enqueue(enc.encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Half an answer" }] } }] })}\n\n`));
              else c.error(new TypeError("Network connection lost."));
            },
          });
          return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
        },
      ],
    });
    const { body: t } = await api("/api/chat/threads", { body: {} });
    const res = await call(`/api/chat/threads/${t.id}/messages`, { body: { content: "Question?" }, cookie });
    const text = await res.text();
    await new Promise((r) => setTimeout(r, 200));
    const rows = await env.DB.prepare("SELECT role, content FROM chat_messages WHERE thread_id = ?1 ORDER BY rowid").bind(t.id).all();
    log("SSE seen by app:", JSON.stringify(text.slice(-160)), "| saved:", JSON.stringify(rows.results));
  });

  it("upstream error before any text: user message saved, no reply; resending gives two user turns in a row", async () => {
    fake = installFakeGemini({ queue: [() => Response.json({ error: { message: "boom" } }, { status: 500 })] });
    const { body: t } = await api("/api/chat/threads", { body: {} });
    const r1 = await call(`/api/chat/threads/${t.id}/messages`, { body: { content: "First try" }, cookie });
    const sse1 = await r1.text();
    const r2 = await call(`/api/chat/threads/${t.id}/messages`, { body: { content: "First try" }, cookie });
    await r2.text();
    const streamCall = fake.calls.filter((c) => c.kind === "stream").at(-1)!;
    log("first SSE:", JSON.stringify(sse1.trim()), "| roles sent to Gemini on retry:", streamCall.body.contents.map((c: { role: string }) => c.role).join(","));
  });
});

// Raw POST/PUT with an arbitrary body string through the worker.
async function exportsFetch(method: string, path: string, body: string): Promise<{ status: number; code: string }> {
  const { exports } = await import("cloudflare:workers");
  const res = await (exports as any).default.fetch(
    new Request(`https://decision-log.test${path}`, {
      method,
      headers: { Cookie: cookie, Origin: "https://decision-log.test", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
      body,
    }),
  );
  const text = await res.text();
  let code = "";
  try {
    code = JSON.parse(text).code ?? "";
  } catch {
    code = text.slice(0, 40);
  }
  return { status: res.status, code };
}
