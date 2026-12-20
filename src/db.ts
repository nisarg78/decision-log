// D1 access for decisions. The lock rules themselves live in migrations/0001_init.sql triggers;
// this module turns their "locked:" errors into 409 Conflict responses.

import { ApiError } from "./http";
import type { Audit, Challenge, Decision, Phase1, Phase2, Status, Triage } from "./types";
import { emptyPhase1 } from "./types";

export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Run a D1 statement, mapping trigger aborts to 409. */
export async function guard<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const at = message.indexOf("locked:");
    if (at >= 0) {
      throw new ApiError(409, "conflict", message.slice(at + "locked:".length).replace(/:\s*SQLITE_CONSTRAINT.*$/, "").trim());
    }
    throw err;
  }
}

export interface DecisionRow {
  id: string;
  title: string;
  description: string;
  category: string | null;
  impact_type: string | null;
  status: string;
  is_private: number;
  created_at: string;
  updated_at: string;
  locked_at: string | null;
  review_date: string | null;
  completed_at: string | null;
  phase_1_json: string;
  phase_2_json: string | null;
  triage_json: string | null;
  challenge_json: string | null;
  ai_audit_json: string | null;
  wisdom_rule: string | null;
  wisdom_category: string | null;
  embedding: string | null;
  embedding_model: string | null;
  version: number;
}

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function toDecision(row: DecisionRow): Decision {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    impact_type: row.impact_type as Decision["impact_type"],
    status: row.status as Status,
    is_private: row.is_private === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
    locked_at: row.locked_at,
    review_date: row.review_date,
    completed_at: row.completed_at,
    phase1: { ...emptyPhase1(), ...(parse<Partial<Phase1>>(row.phase_1_json) ?? {}) },
    phase2: parse<Phase2>(row.phase_2_json),
    triage: parse<Triage>(row.triage_json),
    challenge: parse<Challenge>(row.challenge_json),
    audit: parse<Audit>(row.ai_audit_json),
    wisdom_rule: row.wisdom_rule,
    wisdom_category: row.wisdom_category,
    has_embedding: row.embedding !== null,
    version: row.version ?? 0,
  };
}

export async function getRow(db: D1Database, id: string): Promise<DecisionRow | null> {
  return db.prepare("SELECT * FROM decisions WHERE id = ?1").bind(id).first<DecisionRow>();
}

export async function requireDecision(db: D1Database, id: string): Promise<Decision> {
  const row = await getRow(db, id);
  if (!row) throw new ApiError(404, "not_found", "No decision with that id.");
  return toDecision(row);
}

export async function listDecisions(db: D1Database, status: Status | null): Promise<Decision[]> {
  const stmt = status
    ? db.prepare("SELECT * FROM decisions WHERE status = ?1 ORDER BY updated_at DESC").bind(status)
    : db.prepare("SELECT * FROM decisions ORDER BY updated_at DESC");
  const { results } = await stmt.all<DecisionRow>();
  return results.map(toDecision);
}

/** Move LOCKED decisions whose review date has arrived into PENDING_REVIEW. */
export async function promoteDue(db: D1Database, today: string): Promise<void> {
  await db
    .prepare(
      `UPDATE decisions SET status = 'PENDING_REVIEW', updated_at = ?1
       WHERE status = 'LOCKED' AND review_date IS NOT NULL AND review_date <= ?2`,
    )
    .bind(nowIso(), today)
    .run();
}

export async function insertDraft(
  db: D1Database,
  title: string,
  description: string,
  isPrivate: boolean,
): Promise<string> {
  const id = crypto.randomUUID();
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO decisions (id, title, description, is_private, created_at, updated_at, phase_1_json)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)`,
    )
    .bind(id, title, description, isPrivate ? 1 : 0, now, JSON.stringify(emptyPhase1(description)))
    .run();
  return id;
}

/**
 * Save a draft edit. With `baseVersion`, the save only happens if nobody else saved in between
 * (optimistic locking); returns false when the draft has moved on.
 */
export async function updateDraft(
  db: D1Database,
  id: string,
  title: string,
  description: string,
  phase1: Phase1,
  baseVersion: number | null = null,
): Promise<boolean> {
  const result = await guard(
    db
      .prepare(
        `UPDATE decisions SET title = ?2, description = ?3, phase_1_json = ?4, updated_at = ?5, version = version + 1
         WHERE id = ?1 AND (?6 IS NULL OR version = ?6)`,
      )
      .bind(id, title, description, JSON.stringify(phase1), nowIso(), baseVersion)
      .run(),
  );
  return (result.meta.changes ?? 0) > 0;
}

export async function setPrivacy(db: D1Database, id: string, isPrivate: boolean) {
  // Making a decision private also deletes its embedding (the trigger insists).
  const sql = isPrivate
    ? "UPDATE decisions SET is_private = 1, embedding = NULL, embedding_model = NULL, updated_at = ?2 WHERE id = ?1"
    : "UPDATE decisions SET is_private = 0, updated_at = ?2 WHERE id = ?1";
  await guard(db.prepare(sql).bind(id, nowIso()).run());
}

export async function lockDecision(db: D1Database, id: string, phase1: Phase1, reviewDate: string) {
  const now = nowIso();
  await guard(
    db
      .prepare(
        `UPDATE decisions SET phase_1_json = ?2, review_date = ?3, locked_at = ?4, status = 'LOCKED', updated_at = ?4
         WHERE id = ?1`,
      )
      .bind(id, JSON.stringify(phase1), reviewDate, now)
      .run(),
  );
}

export async function startReview(db: D1Database, id: string) {
  await guard(
    db.prepare("UPDATE decisions SET status = 'PENDING_REVIEW', updated_at = ?2 WHERE id = ?1").bind(id, nowIso()).run(),
  );
}

export async function completeDecision(db: D1Database, id: string, phase2: Phase2) {
  const now = nowIso();
  await guard(
    db
      .prepare(
        "UPDATE decisions SET phase_2_json = ?2, completed_at = ?3, status = 'COMPLETED', updated_at = ?3 WHERE id = ?1",
      )
      .bind(id, JSON.stringify(phase2), now)
      .run(),
  );
}

export async function deleteDraft(db: D1Database, id: string) {
  await guard(db.prepare("DELETE FROM decisions WHERE id = ?1").bind(id).run());
}

export async function setTriage(db: D1Database, id: string, t: Triage) {
  await guard(
    db
      .prepare("UPDATE decisions SET triage_json = ?2, impact_type = ?3, category = ?4, updated_at = ?5 WHERE id = ?1")
      .bind(id, JSON.stringify(t), t.impact_type, t.category, nowIso())
      .run(),
  );
}

export async function setChallenge(db: D1Database, id: string, c: Challenge) {
  await guard(
    db.prepare("UPDATE decisions SET challenge_json = ?2, updated_at = ?3 WHERE id = ?1").bind(id, JSON.stringify(c), nowIso()).run(),
  );
}

export async function setAudit(db: D1Database, id: string, a: Audit) {
  await guard(
    db
      .prepare(
        "UPDATE decisions SET ai_audit_json = ?2, wisdom_rule = ?3, wisdom_category = ?4, updated_at = ?5 WHERE id = ?1",
      )
      .bind(id, JSON.stringify(a), a.wisdom_rule, a.wisdom_category, nowIso())
      .run(),
  );
}

/**
 * Embeddings are stored as "f32:" + base64 of little-endian Float32 values: about 4 KB for 768
 * dimensions instead of ~10 KB of JSON, and decoding is far cheaper than JSON.parse (PERF-01).
 * Older rows stored as a JSON array still decode.
 */
export function encodeVector(vector: number[]): string {
  const bytes = new Uint8Array(new Float32Array(vector).buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `f32:${btoa(binary)}`;
}

export function decodeVector(stored: string): ArrayLike<number> | null {
  try {
    if (stored.startsWith("f32:")) {
      const binary = atob(stored.slice(4));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Float32Array(bytes.buffer);
    }
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? (parsed as number[]) : null;
  } catch {
    return null;
  }
}

export async function setEmbedding(db: D1Database, id: string, vector: number[], model: string) {
  // Only non-private rows; the trigger also refuses private ones.
  await guard(
    db
      .prepare("UPDATE decisions SET embedding = ?2, embedding_model = ?3 WHERE id = ?1 AND is_private = 0")
      .bind(id, encodeVector(vector), model)
      .run(),
  );
}

export interface WisdomEntry {
  decision_id: string;
  title: string;
  rule: string;
  category: string;
  completed_at: string | null;
  is_private: boolean;
}

export async function listWisdom(db: D1Database): Promise<WisdomEntry[]> {
  const { results } = await db
    .prepare(
      `SELECT id, title, wisdom_rule, COALESCE(wisdom_category, category, 'other') AS cat, completed_at, is_private
       FROM decisions WHERE status = 'COMPLETED' AND wisdom_rule IS NOT NULL AND wisdom_rule <> ''
       ORDER BY completed_at DESC`,
    )
    .all<{ id: string; title: string; wisdom_rule: string; cat: string; completed_at: string | null; is_private: number }>();
  return results.map((r) => ({
    decision_id: r.id,
    title: r.title,
    rule: r.wisdom_rule,
    category: r.cat,
    completed_at: r.completed_at,
    is_private: r.is_private === 1,
  }));
}
