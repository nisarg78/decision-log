// Export (JSON backup + readable Markdown) and Import.
//
// Import rules:
//   * Never overwrites anything: decisions whose id already exists are skipped entirely, and every
//     insert is INSERT OR IGNORE (never REPLACE, which would DELETE locked rows).
//   * The lock triggers stay in force. A locked or completed decision is inserted as a DRAFT and
//     walked forward through the legal status changes, each UPDATE guarded by the expected status.
//   * Statements are grouped into db.batch() calls (a batch counts as one query toward D1's
//     50-queries-per-invocation limit). The app sends large files in several requests.
//   * Embeddings are not exported (they're large and can be rebuilt).

import { parseAudit, parseChallenge, parseTriage } from "./coach";
import { cleanPhase1, cleanPhase2, MAX_TEXT, MAX_TITLE } from "./decisions";
import { type DecisionRow, nowIso, toDecision } from "./db";
import { ApiError, json, readJson, SECURITY_HEADERS } from "./http";
import type { Route } from "./router";
import type { Decision, Status } from "./types";
import { normalizeCategory, STATUSES } from "./types";

export const EXPORT_FORMAT = "decision-log-export";
export const EXPORT_VERSION = 1;
/** Per request; the app splits bigger files. Keeps each request well inside the CPU limit. */
export const IMPORT_MAX_DECISIONS = 50;
export const IMPORT_MAX_MESSAGES = 500;
const DECISIONS_PER_BATCH = 20;
const MESSAGES_PER_BATCH = 200;
const IDS_PER_LOOKUP = 90; // D1 allows 100 bound parameters per statement.

type ExportedDecision = Omit<Decision, "has_embedding" | "version">;

interface ThreadRow {
  id: string;
  title: string;
  model_tier: string;
  use_history: number;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  thread_id: string;
  role: string;
  content: string;
  model: string | null;
  created_at: string;
}

interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
}

export interface ExportFile {
  format: string;
  version: number;
  exported_at: string;
  decisions: ExportedDecision[];
  chat_threads: ThreadRow[];
  chat_messages: MessageRow[];
  settings: SettingRow[];
}

export async function buildExport(db: D1Database): Promise<ExportFile> {
  const [d, t, m, s] = await db.batch([
    db.prepare("SELECT * FROM decisions ORDER BY created_at"),
    db.prepare("SELECT * FROM chat_threads ORDER BY created_at"),
    db.prepare("SELECT * FROM chat_messages ORDER BY thread_id, created_at"),
    db.prepare("SELECT * FROM settings ORDER BY key"),
  ]);
  const decisions = (d!.results as DecisionRow[]).map((row) => {
    const { has_embedding: _drop, version: _v, ...rest } = toDecision(row);
    return rest;
  });
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exported_at: nowIso(),
    decisions,
    chat_threads: t!.results as ThreadRow[],
    chat_messages: m!.results as MessageRow[],
    settings: s!.results as SettingRow[],
  };
}

// ---------- Markdown ----------

function mdEscape(s: string): string {
  return s.replace(/\r\n/g, "\n");
}

function section(title: string, body: string | null | undefined): string {
  return body && body.trim() ? `**${title}**\n\n${mdEscape(body.trim())}\n\n` : "";
}

function mdHeader(exportedAt: string, count: number): string {
  return `# Decision Log\n\nExported ${exportedAt}. ${count} decisions.\n`;
}

const MD_CHATS_HEADER = `\n---\n\n# Ask Gemini chats\n`;
const mdThreadHeader = (title: string) => `\n## ${mdEscape(title)}\n\n`;
const mdMessage = (m: MessageRow) => `**${m.role === "user" ? "You" : "Gemini"}:** ${mdEscape(m.content)}\n\n`;

export function toMarkdown(file: ExportFile): string {
  const out: string[] = [mdHeader(file.exported_at, file.decisions.length)];
  for (const d of file.decisions) out.push(mdDecision(d));
  if (file.chat_threads.length) {
    out.push(MD_CHATS_HEADER);
    for (const t of file.chat_threads) {
      out.push(mdThreadHeader(t.title));
      for (const m of file.chat_messages.filter((x) => x.thread_id === t.id)) out.push(mdMessage(m));
    }
  }
  return out.join("");
}

function mdDecision(d: ExportedDecision): string {
  const out: string[] = [];
  {
    const p = d.phase1;
    out.push(`\n---\n\n## ${mdEscape(d.title)}\n`);
    const meta = [`Status: ${d.status}`];
    if (d.impact_type) meta.push(`Impact: ${d.impact_type}`);
    if (d.locked_at) meta.push(`Locked: ${d.locked_at}`);
    if (d.review_date) meta.push(`Review date: ${d.review_date}`);
    if (d.completed_at) meta.push(`Reviewed: ${d.completed_at}`);
    if (d.is_private) meta.push("Private (never sent to Gemini)");
    out.push(`${meta.join("  \n")}\n\n### Before (Phase 1)\n\n`);
    out.push(section("The decision", p.decision_statement));
    if (p.options_considered.length) {
      out.push(
        `**Options considered**\n\n${p.options_considered
          .map((o) => `- ${mdEscape(o)}${o === p.chosen_option ? " **(chosen)**" : ""}`)
          .join("\n")}\n\n`,
      );
    }
    out.push(section("Reasoning and evidence", p.reasoning_and_evidence));
    if (p.assumptions.length) out.push(`**Assumptions**\n\n${p.assumptions.map((a) => `- ${mdEscape(a)}`).join("\n")}\n\n`);
    out.push(section("What success looks like", p.success_criteria));
    out.push(section("Downside and regret check", p.downside_or_regret_check));
    for (const q of p.custom_questions) out.push(section(q.question, q.answer));
    if (d.phase2) {
      const r = d.phase2;
      out.push("### After (Phase 2)\n\n");
      out.push(section("What actually happened", r.actual_outcome));
      if (r.assumption_audit.length) {
        out.push(
          `**Assumptions**\n\n${r.assumption_audit
            .map((a) => `- ${a.held ? "Held" : "Did not hold"}: ${mdEscape(a.assumption)}${a.note ? ` (${mdEscape(a.note)})` : ""}`)
            .join("\n")}\n\n`,
        );
      }
      out.push(section("What I missed", r.blind_spots));
      out.push(section("What I'd change about my process", r.process_improvements));
      out.push(
        section(
          "Would I make the same call again?",
          `${r.would_decide_again ? "Yes" : "No"}${r.would_decide_again_note ? `. ${r.would_decide_again_note}` : ""}`,
        ),
      );
    }
    if (d.audit) {
      out.push("### Coach's audit\n\n");
      out.push(section("Wisdom rule", d.audit.wisdom_rule));
      out.push(section("Verdict", `${d.audit.quadrant} (process ${d.audit.process_quality}, outcome ${d.audit.outcome_quality})`));
      out.push(section("Process", d.audit.process_assessment));
      out.push(section("Luck", d.audit.luck_assessment));
    }
  }
  return out.join("");
}

// ---------- paged export ----------
// The app downloads a backup a page at a time and joins the pages on the phone, so each request
// stays a few milliseconds of Worker CPU however big the log grows (PERF-02). Pages are keyset
// cursors ("after"), so a page never repeats or skips a row.

export const EXPORT_PAGE_DECISIONS = 50;
export const EXPORT_PAGE_MESSAGES = 300;

function pageLimit(raw: string | null, max: number): number {
  const n = raw === null ? max : Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new ApiError(400, "bad_request", "limit must be a positive whole number.");
  return Math.min(n, max);
}

function cursor(raw: string | null, parts: number): string[] | null {
  if (!raw) return null;
  const p = raw.split("|");
  if (p.length !== parts || p.some((x) => !x)) throw new ApiError(400, "bad_request", "That export cursor isn't valid.");
  return p;
}

export async function exportPage(db: D1Database, url: URL): Promise<Record<string, unknown>> {
  const kind = url.searchParams.get("kind");
  const md = (url.searchParams.get("format") ?? "json") === "md";
  if (kind === "meta") {
    const [t, s] = await db.batch([
      db.prepare("SELECT * FROM chat_threads ORDER BY created_at, id"),
      db.prepare("SELECT * FROM settings ORDER BY key"),
    ]);
    return { format: EXPORT_FORMAT, version: EXPORT_VERSION, exported_at: nowIso(), chat_threads: t!.results, settings: s!.results };
  }
  if (kind === "decisions") {
    const limit = pageLimit(url.searchParams.get("limit"), EXPORT_PAGE_DECISIONS);
    const after = cursor(url.searchParams.get("after"), 2);
    const { results } = await db
      .prepare(
        `SELECT * FROM decisions WHERE ?1 IS NULL OR (created_at, id) > (?1, ?2) ORDER BY created_at, id LIMIT ?3`,
      )
      .bind(after?.[0] ?? null, after?.[1] ?? null, limit)
      .all<DecisionRow>();
    const items = results.map((row) => {
      const { has_embedding: _drop, version: _v, ...rest } = toDecision(row);
      return rest;
    });
    const last = results.at(-1);
    const next = results.length === limit && last ? `${last.created_at}|${last.id}` : null;
    if (!md) return { items, next };
    let text = items.map(mdDecision).join("");
    if (!after) {
      const count = await db.prepare("SELECT count(*) AS n FROM decisions").first<{ n: number }>();
      text = mdHeader(nowIso(), count?.n ?? items.length) + text;
    }
    return { text, next };
  }
  if (kind === "messages") {
    const limit = pageLimit(url.searchParams.get("limit"), EXPORT_PAGE_MESSAGES);
    const after = cursor(url.searchParams.get("after"), 3);
    const { results } = await db
      .prepare(
        `SELECT * FROM chat_messages WHERE ?1 IS NULL OR (thread_id, created_at, id) > (?1, ?2, ?3)
         ORDER BY thread_id, created_at, id LIMIT ?4`,
      )
      .bind(after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null, limit)
      .all<MessageRow>();
    const last = results.at(-1);
    const next = results.length === limit && last ? `${last.thread_id}|${last.created_at}|${last.id}` : null;
    if (!md) return { items: results, next };
    // Markdown: a heading whenever the thread changes. (Threads with no messages have nothing to show.)
    const ids = [...new Set(results.map((m) => m.thread_id))];
    const { results: threads } = await db
      .prepare("SELECT id, title FROM chat_threads WHERE id IN (SELECT value FROM json_each(?1))")
      .bind(JSON.stringify(ids))
      .all<{ id: string; title: string }>();
    const titles = new Map(threads.map((t) => [t.id, t.title]));
    let current = after?.[0] ?? null;
    let text = !after && results.length ? MD_CHATS_HEADER : "";
    for (const m of results) {
      if (m.thread_id !== current) {
        text += mdThreadHeader(titles.get(m.thread_id) ?? "Chat");
        current = m.thread_id;
      }
      text += mdMessage(m);
    }
    return { text, next };
  }
  throw new ApiError(400, "bad_request", "kind must be meta, decisions or messages.");
}

// ---------- Import ----------

interface ImportResult {
  imported: { decisions: number; chat_threads: number; chat_messages: number; settings: number };
  skipped: { id: string; kind: string; reason: string }[];
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

const KNOWN_SETTINGS = new Set(["ai_enabled", "default_tier", "model_overrides"]);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const ONE_DAY_MS = 86_400_000;

/** An AI result from a backup goes through the same checks as a fresh Gemini answer (SEC-05). */
function aiField<T extends { prompt_version: string }>(raw: unknown, parse: (v: unknown) => T): T | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = parse(raw);
    const version = (raw as { prompt_version?: unknown }).prompt_version;
    return typeof version === "string" ? { ...parsed, prompt_version: version.slice(0, 40) } : parsed;
  } catch {
    return null;
  }
}

const optionalText = (v: unknown, max = 600) => (typeof v === "string" && v.trim() ? v.slice(0, max) : null);

function validateDecision(raw: unknown): { ok: true; d: ExportedDecision } | { ok: false; reason: string } {
  const d = (raw ?? {}) as Record<string, unknown>;
  // Ids are compared in lower case, so a case-variant of an existing id is the same decision (SEC-10).
  const id = str(d.id)?.toLowerCase();
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return { ok: false, reason: "missing or invalid id" };
  const title = str(d.title);
  if (!title || title.length > MAX_TITLE) return { ok: false, reason: "missing or too-long title" };
  const status = d.status as Status;
  if (!STATUSES.includes(status)) return { ok: false, reason: "unknown status" };
  if (!str(d.created_at)) return { ok: false, reason: "missing created_at" };
  // Same limit as editing: a draft restored with a longer context could never be saved again (CHAOS-8).
  if (typeof d.description === "string" && [...d.description.trim()].length > MAX_TEXT) {
    return { ok: false, reason: `context is longer than ${MAX_TEXT} characters` };
  }
  let phase1;
  let phase2 = null;
  try {
    phase1 = cleanPhase1(d.phase1);
    if (status === "COMPLETED") phase2 = cleanPhase2(d.phase2);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : "invalid phase data" };
  }
  if (status !== "DRAFT" && (!str(d.locked_at) || !phase1.review_date)) {
    return { ok: false, reason: "locked decision without locked_at or review_date" };
  }
  if (status === "COMPLETED" && !str(d.completed_at)) return { ok: false, reason: "completed decision without completed_at" };
  // The lock time is the record's proof of "written before the outcome": it must be a real time,
  // not in the future, and before the review date (SEC-04).
  if (status !== "DRAFT") {
    const lockedAt = String(d.locked_at);
    if (!ISO_TIME.test(lockedAt) || Number.isNaN(Date.parse(lockedAt))) return { ok: false, reason: "invalid locked_at" };
    if (Date.parse(lockedAt) > Date.now() + ONE_DAY_MS) return { ok: false, reason: "locked_at is in the future" };
    if (lockedAt.slice(0, 10) > phase1.review_date!) return { ok: false, reason: "locked_at is after the review date" };
    if (status === "COMPLETED") {
      const completedAt = String(d.completed_at);
      if (!ISO_TIME.test(completedAt) || completedAt < lockedAt) return { ok: false, reason: "invalid completed_at" };
    }
  }
  return {
    ok: true,
    d: {
      ...(d as unknown as ExportedDecision),
      id,
      title,
      status,
      phase1,
      phase2,
      is_private: d.is_private === true,
      description: typeof d.description === "string" ? d.description : "",
      category: typeof d.category === "string" ? normalizeCategory(d.category) : null,
      impact_type: ["hat", "haircut", "tattoo"].includes(d.impact_type as string) ? (d.impact_type as ExportedDecision["impact_type"]) : null,
      triage: aiField(d.triage, parseTriage),
      challenge: aiField(d.challenge, parseChallenge),
      audit: status === "COMPLETED" ? aiField(d.audit, parseAudit) : null,
      wisdom_rule: status === "COMPLETED" ? optionalText(d.wisdom_rule) : null,
      wisdom_category: typeof d.wisdom_category === "string" ? normalizeCategory(d.wisdom_category) : null,
    },
  };
}

type Kind = "decision" | "decision_step" | "chat_thread" | "chat_message" | "setting";
interface Item {
  stmt: D1PreparedStatement;
  kind: Kind;
}

/** Marks rows created by this import; every follow-up step only touches marked rows. */
const IMPORT_MARK = "__importing__";

function decisionStatements(db: D1Database, d: ExportedDecision): Item[] {
  const s: D1PreparedStatement[] = [];
  const updated = str(d.updated_at) ?? d.created_at;
  s.push(
    db
      .prepare(
        `INSERT OR IGNORE INTO decisions
           (id, title, description, category, impact_type, is_private, created_at, updated_at, phase_1_json, triage_json, challenge_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?11, ?8, ?9, ?10)`,
      )
      .bind(
        d.id,
        d.title,
        d.description,
        d.category ?? null,
        ["hat", "haircut", "tattoo"].includes(d.impact_type ?? "") ? d.impact_type : null,
        d.is_private ? 1 : 0,
        d.created_at,
        JSON.stringify(d.phase1),
        d.triage ? JSON.stringify(d.triage) : null,
        d.challenge ? JSON.stringify(d.challenge) : null,
        IMPORT_MARK,
      ),
  );
  const order: Status[] = ["DRAFT", "LOCKED", "PENDING_REVIEW", "COMPLETED"];
  const target = order.indexOf(d.status);
  if (target >= 1) {
    s.push(
      db
        .prepare(
          "UPDATE decisions SET status = 'LOCKED', locked_at = ?2, review_date = ?3 WHERE id = ?1 AND status = 'DRAFT' AND updated_at = ?4",
        )
        .bind(d.id, d.locked_at, d.phase1.review_date, IMPORT_MARK),
    );
  }
  if (target >= 2) {
    s.push(
      db
        .prepare("UPDATE decisions SET status = 'PENDING_REVIEW' WHERE id = ?1 AND status = 'LOCKED' AND updated_at = ?2")
        .bind(d.id, IMPORT_MARK),
    );
  }
  if (target >= 3) {
    s.push(
      db
        .prepare(
          "UPDATE decisions SET status = 'COMPLETED', phase_2_json = ?2, completed_at = ?3 WHERE id = ?1 AND status = 'PENDING_REVIEW' AND updated_at = ?4",
        )
        .bind(d.id, JSON.stringify(d.phase2), d.completed_at, IMPORT_MARK),
    );
    if (d.audit) {
      s.push(
        db
          .prepare(
            "UPDATE decisions SET ai_audit_json = ?2, wisdom_rule = ?3, wisdom_category = ?4 WHERE id = ?1 AND updated_at = ?5",
          )
          .bind(d.id, JSON.stringify(d.audit), d.wisdom_rule ?? d.audit.wisdom_rule ?? null, d.wisdom_category ?? null, IMPORT_MARK),
      );
    }
  }
  s.push(db.prepare("UPDATE decisions SET updated_at = ?2 WHERE id = ?1 AND updated_at = ?3").bind(d.id, updated, IMPORT_MARK));
  return s.map((stmt, i) => ({ stmt, kind: i === 0 ? "decision" : "decision_step" }));
}

async function existingIds(db: D1Database, table: string, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const lookups: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_LOOKUP) {
    const chunk = ids.slice(i, i + IDS_PER_LOOKUP);
    lookups.push(
      db.prepare(`SELECT id FROM ${table} WHERE id IN (${chunk.map((_, j) => `?${j + 1}`).join(", ")})`).bind(...chunk),
    );
  }
  if (lookups.length) {
    for (const res of await db.batch<{ id: string }>(lookups)) for (const r of res.results) found.add(r.id);
  }
  return found;
}

export async function importData(db: D1Database, raw: unknown): Promise<ImportResult> {
  const file = (raw ?? {}) as Partial<ExportFile>;
  if (file.format !== EXPORT_FORMAT) throw new ApiError(400, "bad_request", "This isn't a Decision Log export file.");
  if (file.version !== EXPORT_VERSION) throw new ApiError(400, "bad_request", `Unsupported export version ${String(file.version)}.`);
  const decisions = Array.isArray(file.decisions) ? file.decisions : [];
  const threads = Array.isArray(file.chat_threads) ? file.chat_threads : [];
  const messages = Array.isArray(file.chat_messages) ? file.chat_messages : [];
  const settings = Array.isArray(file.settings) ? file.settings : [];
  if (decisions.length > IMPORT_MAX_DECISIONS || messages.length > IMPORT_MAX_MESSAGES) {
    throw new ApiError(
      413,
      "too_large",
      `Send at most ${IMPORT_MAX_DECISIONS} decisions and ${IMPORT_MAX_MESSAGES} messages per request (the app splits files automatically).`,
    );
  }

  const result: ImportResult = { imported: { decisions: 0, chat_threads: 0, chat_messages: 0, settings: 0 }, skipped: [] };

  // Decisions
  const valid: ExportedDecision[] = [];
  for (const raw of decisions) {
    const v = validateDecision(raw);
    if (v.ok) valid.push(v.d);
    else result.skipped.push({ id: String((raw as { id?: unknown })?.id ?? "?"), kind: "decision", reason: v.reason });
  }
  const existing = await existingIds(db, "decisions", valid.map((d) => d.id));
  const fresh = valid.filter((d) => {
    if (existing.has(d.id)) {
      result.skipped.push({ id: d.id, kind: "decision", reason: "already exists (left unchanged)" });
      return false;
    }
    return true;
  });
  const batches: Item[][] = [];
  for (let i = 0; i < fresh.length; i += DECISIONS_PER_BATCH) {
    batches.push(fresh.slice(i, i + DECISIONS_PER_BATCH).flatMap((d) => decisionStatements(db, d)));
  }

  // Chat threads, then messages whose thread exists in the file or the database.
  const validThreads = threads.filter(
    (t): t is ThreadRow => !!str(t?.id) && !!str(t?.title) && !!str(t?.created_at),
  );
  const existingThreads = await existingIds(db, "chat_threads", validThreads.map((t) => t.id));
  const threadIds = new Set([...validThreads.map((t) => t.id), ...existingThreads]);
  const threadStmts = validThreads
    .filter((t) => !existingThreads.has(t.id))
    .map((t): Item => ({
      kind: "chat_thread",
      stmt: db
        .prepare(
          `INSERT OR IGNORE INTO chat_threads (id, title, model_tier, use_history, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        )
        .bind(
          t.id,
          t.title.slice(0, 200),
          ["fast", "balanced", "deep"].includes(t.model_tier) ? t.model_tier : "balanced",
          t.use_history === 1 ? 1 : 0,
          t.created_at,
          str(t.updated_at) ?? t.created_at,
        ),
    }));
  if (threadStmts.length) batches.push(threadStmts);

  const msgStmts: Item[] = [];
  for (const m of messages) {
    if (!str(m?.id) || !threadIds.has(m.thread_id) || !["user", "model"].includes(m.role) || typeof m.content !== "string") {
      result.skipped.push({ id: String(m?.id ?? "?"), kind: "chat_message", reason: "invalid or its chat is missing" });
      continue;
    }
    msgStmts.push({
      kind: "chat_message",
      stmt: db
        .prepare(
          "INSERT OR IGNORE INTO chat_messages (id, thread_id, role, content, model, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )
        .bind(m.id, m.thread_id, m.role, m.content, m.model ?? null, str(m.created_at) ?? nowIso()),
    });
  }
  for (let i = 0; i < msgStmts.length; i += MESSAGES_PER_BATCH) batches.push(msgStmts.slice(i, i + MESSAGES_PER_BATCH));

  // Settings: existing values on this server win.
  // Only settings this app knows; their values are re-checked when read (SEC-11).
  const settingStmts = settings
    .filter((s) => KNOWN_SETTINGS.has(String(s?.key)) && typeof s.value === "string" && s.value.length <= 2000)
    .map(
      (s): Item => ({
        kind: "setting",
        stmt: db
          .prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)")
          .bind(s.key, s.value, str(s.updated_at) ?? nowIso()),
      }),
    );
  if (settingStmts.length) batches.push(settingStmts);

  for (const batch of batches) {
    const results = await db.batch(batch.map((item) => item.stmt));
    results.forEach((r, i) => {
      const kind = batch[i]!.kind;
      if (!r.meta.changes || kind === "decision_step") return;
      const key = kind === "decision" ? "decisions" : kind === "chat_thread" ? "chat_threads" : kind === "chat_message" ? "chat_messages" : "settings";
      result.imported[key] += 1;
    });
  }
  return result;
}

// ---------- routes ----------

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function exportHandler(request: Request, env: Env): Promise<Response> {
  const format = new URL(request.url).searchParams.get("format") ?? "json";
  const file = await buildExport(env.DB);
  if (format === "md") {
    return new Response(toMarkdown(file), {
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="decision-log-${today()}.md"`,
      },
    });
  }
  if (format !== "json") throw new ApiError(400, "bad_request", "format must be json or md.");
  return json(file, 200, { "Content-Disposition": `attachment; filename="decision-log-${today()}.json"` });
}

async function importHandler(request: Request, env: Env): Promise<Response> {
  return json(await importData(env.DB, await readJson(request)));
}

export const exportRoutes: Route[] = [
  { method: "GET", pattern: /^\/api\/export$/, handler: (r, e) => exportHandler(r, e) },
  { method: "GET", pattern: /^\/api\/export\/page$/, handler: async (r, e) => json(await exportPage(e.DB, new URL(r.url))) },
  { method: "POST", pattern: /^\/api\/import$/, handler: (r, e) => importHandler(r, e) },
];
