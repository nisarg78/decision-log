// perf-profiler: count D1 queries (and rows read/written) per API request, against a DB seeded with
// the realistic export from the local server (200 decisions, 50 threads, 1,000 messages) + dense embeddings.
// Every prepare().first/all/run/raw counts as one query; a batch() counts as ONE query (D1's rule).
// Run: npx vitest run audit/perf
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../../src/index";
import { installFakeGemini } from "../../test/fake-gemini";
import fixtureText from "./fixture-export.json?raw";

interface Rec { route: string; phase: "request" | "waitUntil"; queries: number; statements: number; rows_read: number; rows_written: number; sql: string[] }
const results: Rec[] = [];

let counter = { queries: 0, statements: 0, rows_read: 0, rows_written: 0, sql: [] as string[] };
const reset = () => (counter = { queries: 0, statements: 0, rows_read: 0, rows_written: 0, sql: [] });
const real = new WeakMap<object, D1PreparedStatement>();
const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 70);

function meta(m: any) {
  counter.rows_read += m?.rows_read ?? 0;
  counter.rows_written += m?.rows_written ?? 0;
}

function wrapStmt(stmt: D1PreparedStatement, sql: string): D1PreparedStatement {
  const w: any = {
    bind: (...a: unknown[]) => wrapStmt(stmt.bind(...a), sql),
    async first(col?: string) {
      counter.queries++; counter.statements++; counter.sql.push(short(sql));
      const r = await stmt.all<any>();
      meta(r.meta);
      const row = r.results[0] ?? null;
      return col ? (row ? row[col] : null) : row;
    },
    async all() { counter.queries++; counter.statements++; counter.sql.push(short(sql)); const r = await stmt.all(); meta(r.meta); return r; },
    async run() { counter.queries++; counter.statements++; counter.sql.push(short(sql)); const r = await stmt.run(); meta(r.meta); return r; },
    async raw(o?: any) { counter.queries++; counter.statements++; counter.sql.push(short(sql)); return stmt.raw(o); },
  };
  real.set(w, stmt);
  return w as D1PreparedStatement;
}

const countingDb = (db: D1Database): D1Database =>
  ({
    prepare: (sql: string) => wrapStmt(db.prepare(sql), sql),
    async batch(stmts: D1PreparedStatement[]) {
      counter.queries++;
      counter.statements += stmts.length;
      counter.sql.push(`BATCH[${stmts.length}]`);
      const r = await db.batch(stmts.map((s) => real.get(s as object) ?? s));
      for (const x of r) meta(x.meta);
      return r;
    },
    exec: (q: string) => db.exec(q),
    dump: () => (db as any).dump(),
    withSession: (db as any).withSession?.bind(db),
  }) as unknown as D1Database;

const ORIGIN = "https://decision-log.test";
const penv = { ...env, DB: countingDb(env.DB), APP_PASSPHRASE: "correct horse battery staple test passphrase", GEMINI_API_KEY: "k" } as unknown as Env;
let cookie = "";

async function hit(route: string, path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { "CF-Connecting-IP": "203.0.113.9", Origin: ORIGIN, ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const ctx = createExecutionContext();
  reset();
  const res = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }) as any, penv, ctx);
  const text = await res.text(); // drains SSE too
  const req = { ...counter };
  reset();
  await waitOnExecutionContext(ctx);
  const after = { ...counter };
  results.push({ route, phase: "request", ...req, sql: req.sql });
  if (after.queries) results.push({ route, phase: "waitUntil", ...after, sql: after.sql });
  return { status: res.status, text, json: () => JSON.parse(text), headers: res.headers, req, bytes: text.length };
}

const fixture = JSON.parse(fixtureText);
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const fullP1 = (rd: string) => ({ decision_statement: "Rewrite the billing service in Go", options_considered: ["Rewrite", "Refactor"], chosen_option: "Rewrite", reasoning_and_evidence: "billing latency evidence data", assumptions: ["team has capacity"], success_criteria: "p95 under 200ms", downside_or_regret_check: "cost", custom_questions: [], review_date: rd });

describe("D1 queries per request", () => {
  it("measures every route on an empty DB, then on the seeded DB", async () => {
    const fake = installFakeGemini({ streamPieces: ["Hello ", "**there**", "\n\n- a\n- b"] });
    const sizes: Record<string, number> = {};

    // ---- auth ----
    let r = await hit("POST /api/auth/login (wrong)", "/api/auth/login", "POST", { passphrase: "nope-nope-nope-nope" });
    expect(r.status).toBe(401);
    r = await hit("POST /api/auth/login (ok)", "/api/auth/login", "POST", { passphrase: "correct horse battery staple test passphrase" });
    expect(r.status).toBe(200);
    cookie = (r.headers.get("Set-Cookie") ?? "").split(";")[0]!;
    await hit("GET /api/auth/session", "/api/auth/session");
    await hit("GET /api/health", "/api/health");
    await hit("GET /api/decisions [empty DB]", "/api/decisions");
    await hit("GET /api/wisdom [empty DB]", "/api/wisdom");

    // ---- seed through the import endpoint: 4 chunks of 50 decisions, then 2 chunks of 500 messages ----
    for (let i = 0; i < 200; i += 50) {
      r = await hit(`POST /api/import (50 decisions, chunk ${i / 50 + 1})`, "/api/import", "POST", { format: fixture.format, version: 1, exported_at: fixture.exported_at, decisions: fixture.decisions.slice(i, i + 50), chat_threads: [], chat_messages: [], settings: [] });
      expect(r.status).toBe(200);
      expect(r.json().imported.decisions).toBe(50);
    }
    for (let i = 0; i < 1000; i += 500) {
      r = await hit(`POST /api/import (50 threads + 500 messages, chunk ${i / 500 + 1})`, "/api/import", "POST", { format: fixture.format, version: 1, exported_at: fixture.exported_at, decisions: [], chat_threads: fixture.chat_threads, chat_messages: fixture.chat_messages.slice(i, i + 500), settings: [] });
      expect(r.json().imported.chat_messages).toBe(500);
    }
    // Dense 768-d embeddings on every non-private, non-draft decision (export doesn't carry them).
    const { results: ids } = await env.DB.prepare("SELECT id FROM decisions WHERE is_private = 0 AND status <> 'DRAFT'").all<{ id: string }>();
    let s = 7;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
    for (const { id } of ids) {
      const v = Array.from({ length: 32 }, () => Number((rnd() * 0.06).toPrecision(8)));
      // 32 dims: the test fake (hashEmbedding) returns 32-d query vectors, so cosine really runs for every row.
      await env.DB.prepare("UPDATE decisions SET embedding = ?2, embedding_model = 'gemini-embedding-2' WHERE id = ?1").bind(id, JSON.stringify(v)).run();
    }
    sizes.embedded = ids.length;

    // ---- decisions ----
    r = await hit("GET /api/decisions (200 rows)", "/api/decisions");
    sizes.list_bytes = r.bytes;
    r = await hit("GET /api/decisions?status=completed", "/api/decisions?status=completed");
    sizes.list_completed_bytes = r.bytes;
    r = await hit("GET /api/wisdom (seeded)", "/api/wisdom");
    sizes.wisdom_bytes = r.bytes;
    r = await hit("POST /api/decisions (create)", "/api/decisions", "POST", { title: "Rewrite billing", description: "billing latency" });
    const id = r.json().id;
    await hit("GET /api/decisions/:id", `/api/decisions/${id}`);
    await hit("PUT /api/decisions/:id/draft", `/api/decisions/${id}/draft`, "PUT", { title: "Rewrite billing", phase1: fullP1(day(30)) });
    await hit("POST /:id/structure (AI)", `/api/decisions/${id}/structure`, "POST", { note: "should I rewrite billing in go or refactor it" });
    await hit("POST /:id/triage (AI)", `/api/decisions/${id}/triage`, "POST", {});
    await hit("POST /:id/challenge (AI)", `/api/decisions/${id}/challenge`, "POST", {});
    r = await hit("GET /:id/related (200 completed scanned, embeddings)", `/api/decisions/${id}/related`);
    sizes.related_method = r.json().method;
    await hit("PUT /:id/privacy", `/api/decisions/${id}/privacy`, "PUT", { is_private: false });
    await hit("POST /:id/lock (+embed in waitUntil)", `/api/decisions/${id}/lock`, "POST", {});
    await hit("POST /:id/start-review", `/api/decisions/${id}/start-review`, "POST", {});
    await hit("POST /:id/complete (+audit inline)", `/api/decisions/${id}/complete`, "POST", { phase2: { actual_outcome: "ok", assumption_audit: [{ assumption: "team has capacity", held: true, note: "" }], blind_spots: "x", process_improvements: "y", would_decide_again: true, would_decide_again_note: "" } });
    await hit("POST /:id/audit (AI re-run)", `/api/decisions/${id}/audit`, "POST", {});
    const priv = (await hit("POST /api/decisions (private)", "/api/decisions", "POST", { title: "Private thing", is_private: true })).json().id;
    await hit("GET /:id/related (private: keyword over 200)", `/api/decisions/${priv}/related`);
    await hit("DELETE /api/decisions/:id (draft)", `/api/decisions/${priv}`, "DELETE");

    // ---- chat ----
    await hit("GET /api/chat/threads", "/api/chat/threads");
    const tid = fixture.chat_threads[0].id;
    r = await hit("GET /api/chat/threads/:id (20 msgs)", `/api/chat/threads/${tid}`);
    sizes.thread_bytes = r.bytes;
    await hit("PUT /api/chat/threads/:id", `/api/chat/threads/${tid}`, "PUT", { model_tier: "fast" });
    await hit("POST /chat/threads/:id/messages (no history)", `/api/chat/threads/${tid}/messages`, "POST", { content: "How should I think about billing?", use_history: false });
    await hit("POST /chat/threads/:id/messages (use_history)", `/api/chat/threads/${tid}/messages`, "POST", { content: "How should I think about billing latency evidence?", use_history: true });
    const nt = (await hit("POST /api/chat/threads", "/api/chat/threads", "POST", {})).json().id;
    await hit("DELETE /api/chat/threads/:id", `/api/chat/threads/${nt}`, "DELETE");

    // ---- export / settings / misc ----
    r = await hit("GET /api/export?format=json", "/api/export?format=json");
    sizes.export_json = r.bytes;
    r = await hit("GET /api/export?format=md", "/api/export?format=md");
    sizes.export_md = r.bytes;
    await hit("GET /api/settings", "/api/settings");
    await hit("PUT /api/settings (all 3 keys)", "/api/settings", "PUT", { ai_enabled: true, default_tier: "fast", model_overrides: { fast: "gemini-x" } });
    await hit("POST /api/settings/check-gemini", "/api/settings/check-gemini", "POST", {});
    await hit("GET /api/nope (404)", "/api/nope");
    await hit("POST /api/auth/logout", "/api/auth/logout", "POST", {});
    fake.restore();

    console.log("PERF_SIZES " + JSON.stringify(sizes));
    console.log("PERF_RESULTS " + JSON.stringify(results));
  }, 300_000);
});
