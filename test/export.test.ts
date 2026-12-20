// Task 8: export (JSON + Markdown) and import (batched, INSERT OR IGNORE, never touching existing rows).
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { buildExport, type ExportFile, IMPORT_MAX_DECISIONS, importData } from "../src/export";
import { api as rawApi, type CallOptions, call, signIn } from "./helpers";

let cookie = "";
const api = (path: string, opts: CallOptions = {}) => rawApi(path, { ...opts, cookie });
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const phase1 = {
  decision_statement: "Move to design or stay",
  options_considered: ["Move", "Stay"],
  chosen_option: "Move",
  reasoning_and_evidence: "Evidence.",
  assumptions: ["Lead stays"],
  success_criteria: "Ship something.",
  downside_or_regret_check: "Seniority.",
  custom_questions: [],
  review_date: inDays(30),
};
const phase2 = {
  actual_outcome: "Cancelled.",
  assumption_audit: [{ assumption: "Lead stays", held: false, note: "Left." }],
  blind_spots: "Funding.",
  process_improvements: "Ask about runway.",
  would_decide_again: true,
  would_decide_again_note: "",
};

async function make(title: string, upTo: "DRAFT" | "LOCKED" | "PENDING_REVIEW" | "COMPLETED", isPrivate = false) {
  const { body: d } = await api("/api/decisions", { body: { title, description: "d", is_private: isPrivate } });
  await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1 } });
  if (upTo === "DRAFT") return d.id as string;
  await api(`/api/decisions/${d.id}/lock`, { method: "POST" });
  if (upTo === "LOCKED") return d.id as string;
  await api(`/api/decisions/${d.id}/start-review`, { method: "POST" });
  if (upTo === "PENDING_REVIEW") return d.id as string;
  await api(`/api/decisions/${d.id}/complete`, { body: { phase2 } });
  return d.id as string;
}

let ids: Record<string, string> = {};

beforeAll(async () => {
  cookie = await signIn();
  ids = {
    draft: await make("A draft", "DRAFT"),
    locked: await make("A locked one", "LOCKED"),
    pending: await make("Ready to review", "PENDING_REVIEW"),
    completed: await make("Reviewed one", "COMPLETED"),
    private: await make("Private one", "LOCKED", true),
  };
  // A complete audit, as runAudit stores it (import re-validates audits like a Gemini answer).
  const audit = {
    process_quality: "sound",
    outcome_quality: "bad",
    quadrant: "bad_break",
    process_assessment: "Checked the team and the role.",
    luck_assessment: "The lead left unexpectedly.",
    resulting_flag: "none",
    resulting_explanation: "",
    key_lessons: ["Ask about runway."],
    wisdom_rule: "Ask about runway first.",
    wisdom_category: "career",
    prompt_version: "2026-12-19.v2",
  };
  await env.DB.prepare("UPDATE decisions SET ai_audit_json = ?2, wisdom_rule = ?3, wisdom_category = 'career' WHERE id = ?1")
    .bind(ids.completed, JSON.stringify(audit), audit.wisdom_rule)
    .run();
  await env.DB.prepare("UPDATE decisions SET embedding = '[0.5,0.5]', embedding_model = 'm' WHERE id = ?1").bind(ids.locked).run();
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO chat_threads (id, title, created_at, updated_at) VALUES ('t1', 'Career chat', ?1, ?1)").bind(now),
    env.DB.prepare("INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES ('m1', 't1', 'user', 'Should I switch?', ?1)").bind(now),
    env.DB.prepare("INSERT INTO chat_messages (id, thread_id, role, content, model, created_at) VALUES ('m2', 't1', 'model', 'Consider runway.', 'g', ?1)").bind(now),
    env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('ai_enabled', 'true', ?1)").bind(now),
  ]);
});

describe("export", () => {
  it("downloads a complete JSON backup without embeddings", async () => {
    const res = await call("/api/export?format=json", { cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toMatch(/attachment; filename="decision-log-\d{4}-\d{2}-\d{2}\.json"/);
    const file = (await res.json()) as ExportFile;
    expect(file).toMatchObject({ format: "decision-log-export", version: 1 });
    expect(file.decisions).toHaveLength(5);
    expect(file.chat_threads).toHaveLength(1);
    expect(file.chat_messages).toHaveLength(2);
    expect(file.settings).toEqual([expect.objectContaining({ key: "ai_enabled", value: "true" })]);
    const text = JSON.stringify(file);
    expect(text).not.toContain("embedding");
    expect(text).not.toContain("has_embedding");
  });

  it("downloads a readable Markdown bundle", async () => {
    const res = await call("/api/export?format=md", { cookie });
    expect(res.headers.get("Content-Type")).toContain("text/markdown");
    const md = await res.text();
    for (const s of ["# Decision Log", "## A locked one", "- Move **(chosen)**", "### After (Phase 2)", "Ask about runway first.", "Private (never sent to Gemini)", "**You:** Should I switch?"]) {
      expect(md).toContain(s);
    }
  });

  it("needs sign-in", async () => {
    expect((await call("/api/export", { cookie: null })).status).toBe(401);
    expect((await call("/api/import", { body: {}, cookie: null })).status).toBe(401);
  });
});

describe("import", () => {
  it("round-trips everything into an empty database, keeping states and lock rules", async () => {
    const original = await buildExport(env.DB);
    const result = await importData(env.DB2, original);
    expect(result.imported).toEqual({ decisions: 5, chat_threads: 1, chat_messages: 2, settings: 1 });
    expect(result.skipped).toEqual([]);

    const copy = await buildExport(env.DB2);
    const strip = (f: ExportFile) => ({ ...f, exported_at: "" });
    expect(strip(copy)).toEqual(strip(original));

    // The imported locked decision is still protected by the triggers.
    await expect(
      env.DB2.prepare("UPDATE decisions SET phase_1_json = '{}' WHERE id = ?1").bind(ids.locked).run(),
    ).rejects.toThrow(/locked:/);
    await expect(env.DB2.prepare("DELETE FROM decisions WHERE id = ?1").bind(ids.completed).run()).rejects.toThrow(/locked:/);
  });

  it("never changes existing decisions, even when the file has different content for the same id", async () => {
    const file = await buildExport(env.DB);
    const tampered = file.decisions.map((d) => ({ ...d, title: "TAMPERED", phase1: { ...d.phase1, decision_statement: "TAMPERED" } }));
    const result = await importData(env.DB, { ...file, decisions: tampered });
    expect(result.imported.decisions).toBe(0);
    expect(result.skipped.filter((s) => s.reason.startsWith("already exists"))).toHaveLength(5);
    const { results } = await env.DB.prepare("SELECT title FROM decisions WHERE title = 'TAMPERED'").all();
    expect(results).toHaveLength(0);
  });

  it("skips invalid entries with reasons instead of failing the whole import", async () => {
    const file = await buildExport(env.DB);
    const result = await importData(env.DB2, {
      ...file,
      decisions: [
        { id: "nope", title: "x" },
        { ...file.decisions[0]!, id: crypto.randomUUID(), status: "LOCKED", locked_at: null },
        { ...file.decisions[0]!, id: crypto.randomUUID(), status: "WEIRD" },
      ],
      chat_threads: [],
      chat_messages: [{ id: "orphan", thread_id: "missing", role: "user", content: "hi", model: null, created_at: "x" }],
      settings: [],
    });
    expect(result.imported.decisions).toBe(0);
    expect(result.skipped.map((s) => s.reason)).toEqual([
      "missing or invalid id",
      "locked decision without locked_at or review_date",
      "unknown status",
      "invalid or its chat is missing",
    ]);
  });

  it(`imports ${IMPORT_MAX_DECISIONS} completed decisions in one request (batched under D1's per-request query limit)`, async () => {
    const file = await buildExport(env.DB);
    const completed = file.decisions.find((d) => d.status === "COMPLETED")!;
    const many = Array.from({ length: IMPORT_MAX_DECISIONS }, () => ({ ...completed, id: crypto.randomUUID() }));
    const res = await api("/api/import", { body: { ...file, decisions: many, chat_threads: [], chat_messages: [], settings: [] } });
    expect(res.status).toBe(200);
    expect(res.body.imported.decisions).toBe(IMPORT_MAX_DECISIONS);
  });

  it("asks the app to split files that are too large", async () => {
    const file = await buildExport(env.DB);
    const tooMany = Array.from({ length: IMPORT_MAX_DECISIONS + 1 }, () => ({ ...file.decisions[0]!, id: crypto.randomUUID() }));
    const res = await api("/api/import", { body: { ...file, decisions: tooMany } });
    expect(res.status).toBe(413);
  });

  it("rejects files that aren't Decision Log exports", async () => {
    expect((await api("/api/import", { body: { hello: "world" } })).status).toBe(400);
    expect((await api("/api/import", { body: { format: "decision-log-export", version: 99 } })).status).toBe(400);
  });
});
