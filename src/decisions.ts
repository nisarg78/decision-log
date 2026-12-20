// Decisions API: drafts, locking, reviews. AI routes are added in coach.ts.

import * as db from "./db";
import { ApiError, json, readJson } from "./http";
import type { Route } from "./router";
import type { AssumptionCheck, CustomQuestion, Decision, Phase1, Phase2, Status } from "./types";
import { STATUSES } from "./types";

export const MAX_TEXT = 5_000;
export const MAX_TITLE = 200;
export const MAX_ITEMS = 20;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDay(s: string): boolean {
  if (!DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/**
 * "Today" in the user's time zone. Workers run on UTC, so the app sends the phone's local date in
 * X-Local-Date. It's trusted only within a day of UTC, so a bad clock can't unlock reviews early.
 */
export function localToday(request: Request): string {
  const utc = new Date().toISOString().slice(0, 10);
  const claimed = request.headers.get("X-Local-Date") ?? "";
  if (!isValidDay(claimed)) return utc;
  const diffDays = Math.abs(Date.parse(`${claimed}T00:00:00Z`) - Date.parse(`${utc}T00:00:00Z`)) / 86_400_000;
  return diffDays <= 1 ? claimed : utc;
}

/** The names people see for each field, used in error messages (CHAOS-8). */
const FIELD_LABELS: Record<string, string> = {
  title: "The title",
  description: "The context",
  decision_statement: "\u201cWhat are you deciding?\u201d",
  chosen_option: "The chosen option",
  reasoning_and_evidence: "\u201cWhy this option?\u201d",
  success_criteria: "\u201cWhat does success look like?\u201d",
  downside_or_regret_check: "The downside check",
  review_date: "The review date",
  actual_outcome: "\u201cWhat actually happened?\u201d",
  blind_spots: "\u201cWhat did you miss?\u201d",
  process_improvements: "\u201cWhat would you change?\u201d",
  would_decide_again_note: "The note on deciding again",
  assumption: "An assumption",
  note: "A note",
  option: "An option",
};

function text(field: string, value: unknown, max = MAX_TEXT): string {
  if (value === undefined || value === null) return "";
  const label = FIELD_LABELS[field] ?? field;
  if (typeof value !== "string") throw new ApiError(400, "bad_request", `${label} must be text.`);
  const trimmed = value.trim();
  if ([...trimmed].length > max) {
    throw new ApiError(422, "too_long", `${label} is too long: at most ${max.toLocaleString("en")} characters.`);
  }
  return trimmed;
}

function list(field: string, value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ApiError(400, "bad_request", `${field} must be a list.`);
  const name = (i: number) => (field === "options_considered" ? `Option ${i + 1}` : field === "assumptions" ? `Assumption ${i + 1}` : `${field} item ${i + 1}`);
  const items = value.map((v, i) => text(name(i), v)).filter((v) => v !== "");
  if (items.length > MAX_ITEMS) throw new ApiError(400, "bad_request", `${field} is limited to ${MAX_ITEMS} items.`);
  return items;
}

export function cleanPhase1(raw: unknown): Phase1 {
  const p = (raw ?? {}) as Record<string, unknown>;
  const customRaw = p.custom_questions ?? [];
  if (!Array.isArray(customRaw)) throw new ApiError(400, "bad_request", "custom_questions must be a list.");
  const custom: CustomQuestion[] = customRaw
    .map((q, i) => {
      const item = (q ?? {}) as Record<string, unknown>;
      return {
        question: text(`question ${i + 1}`, item.question),
        answer: text(`answer ${i + 1}`, item.answer),
      };
    })
    .filter((q) => q.question !== "");
  if (custom.length > MAX_ITEMS) throw new ApiError(400, "bad_request", `At most ${MAX_ITEMS} custom questions.`);
  // A date is checked as a date, not as text with a length limit.
  const reviewRaw = text("review_date", p.review_date, 100);
  if (reviewRaw && !isValidDay(reviewRaw)) {
    throw new ApiError(400, "bad_request", "The review date must be a real date, like 2027-06-30.");
  }
  return {
    decision_statement: text("decision_statement", p.decision_statement),
    options_considered: list("options_considered", p.options_considered),
    chosen_option: text("chosen_option", p.chosen_option),
    reasoning_and_evidence: text("reasoning_and_evidence", p.reasoning_and_evidence),
    assumptions: list("assumptions", p.assumptions),
    success_criteria: text("success_criteria", p.success_criteria),
    downside_or_regret_check: text("downside_or_regret_check", p.downside_or_regret_check),
    custom_questions: custom,
    review_date: reviewRaw || null,
  };
}

/** Everything Phase 1 needs before it can be locked. Returns all problems at once. */
export function lockProblems(p: Phase1, today: string): string[] {
  const problems: string[] = [];
  if (!p.decision_statement) problems.push("Describe the decision.");
  if (p.options_considered.length < 2) problems.push("List at least two options: the one you chose and one you didn't.");
  if (!p.chosen_option) problems.push("Say which option you chose.");
  else if (!p.options_considered.includes(p.chosen_option)) problems.push("Your chosen option must be one of your options.");
  if (!p.reasoning_and_evidence) problems.push("Write down your reasoning and evidence.");
  if (p.assumptions.length === 0) problems.push("Add at least one assumption that must hold true.");
  if (!p.success_criteria) problems.push("Define what success looks like.");
  if (!p.downside_or_regret_check) problems.push("Fill in the downside and regret check.");
  if (!p.review_date) problems.push("Pick a review date.");
  else if (p.review_date <= today) problems.push("The review date must be in the future.");
  return problems;
}

/**
 * How many of the 7 required Phase 1 pieces pass lockProblems' rules (for "X of 7 done").
 * The app's public/js/util.js lockChecks() applies the same 7 rules (REL-004).
 */
export function lockProgress(p: Phase1, today = new Date().toISOString().slice(0, 10)): { done: number; total: number } {
  const checks = [
    p.decision_statement !== "",
    p.options_considered.length >= 2 && p.chosen_option !== "" && p.options_considered.includes(p.chosen_option),
    p.reasoning_and_evidence !== "",
    p.assumptions.length > 0,
    p.success_criteria !== "",
    p.downside_or_regret_check !== "",
    p.review_date !== null && p.review_date > today,
  ];
  return { done: checks.filter(Boolean).length, total: checks.length };
}

export function cleanPhase2(raw: unknown): Phase2 {
  const p = (raw ?? {}) as Record<string, unknown>;
  const auditRaw = p.assumption_audit ?? [];
  if (!Array.isArray(auditRaw)) throw new ApiError(400, "bad_request", "assumption_audit must be a list.");
  const audit: AssumptionCheck[] = auditRaw
    .map((a, i) => {
      const item = (a ?? {}) as Record<string, unknown>;
      if (typeof item.held !== "boolean") {
        throw new ApiError(400, "bad_request", `Say whether assumption ${i + 1} held.`);
      }
      return { assumption: text("assumption", item.assumption), held: item.held, note: text("note", item.note) };
    })
    .filter((a) => a.assumption !== "");
  if (audit.length > MAX_ITEMS) throw new ApiError(400, "bad_request", `At most ${MAX_ITEMS} assumption checks.`);
  if (typeof p.would_decide_again !== "boolean") {
    throw new ApiError(422, "validation", "Say whether you would make the same call again.");
  }
  return {
    actual_outcome: text("actual_outcome", p.actual_outcome),
    assumption_audit: audit,
    blind_spots: text("blind_spots", p.blind_spots),
    process_improvements: text("process_improvements", p.process_improvements),
    would_decide_again: p.would_decide_again,
    would_decide_again_note: text("would_decide_again_note", p.would_decide_again_note),
  };
}

export function completeProblems(p: Phase2, phase1: Phase1): string[] {
  const problems: string[] = [];
  if (!p.actual_outcome) problems.push("Describe what actually happened.");
  if (phase1.assumptions.length > 0 && p.assumption_audit.length < phase1.assumptions.length) {
    problems.push("Mark every Phase 1 assumption as held or not.");
  }
  if (!p.blind_spots) problems.push('Note what you missed (write "nothing" if truly nothing).');
  if (!p.process_improvements) problems.push("Write what you'd change about your process next time.");
  return problems;
}

export function requireStatus(d: Decision, wanted: Status, action: string): void {
  if (d.status !== wanted) {
    throw new ApiError(409, "conflict", `Can't ${action}: this decision is ${d.status} (needs ${wanted}).`);
  }
}

function withProgress(d: Decision) {
  return { ...d, lock_progress: lockProgress(d.phase1) };
}

// ---------- handlers ----------

async function list_(request: Request, env: Env): Promise<Response> {
  await db.promoteDue(env.DB, localToday(request));
  const raw = new URL(request.url).searchParams.get("status");
  let status: Status | null = null;
  if (raw) {
    const upper = raw.toUpperCase();
    if (!(STATUSES as string[]).includes(upper)) throw new ApiError(400, "bad_request", `Unknown status ${raw}.`);
    status = upper as Status;
  }
  return json((await db.listDecisions(env.DB, status)).map(withProgress));
}

async function create(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ title?: unknown; description?: unknown; is_private?: unknown }>(request);
  const title = text("title", body.title, MAX_TITLE);
  if (!title) throw new ApiError(422, "validation", "Give the decision a short title.");
  const description = text("description", body.description);
  const id = await db.insertDraft(env.DB, title, description, body.is_private === true);
  return json(withProgress(await db.requireDecision(env.DB, id)), 201);
}

async function get(request: Request, env: Env, id: string): Promise<Response> {
  await db.promoteDue(env.DB, localToday(request));
  return json(withProgress(await db.requireDecision(env.DB, id)));
}

async function updateDraft(request: Request, env: Env, id: string): Promise<Response> {
  const d = await db.requireDecision(env.DB, id);
  requireStatus(d, "DRAFT", "edit");
  const body = await readJson<{ title?: unknown; description?: unknown; phase1?: unknown; base_version?: unknown }>(request);
  const title = body.title === undefined ? d.title : text("title", body.title, MAX_TITLE);
  if (!title) throw new ApiError(422, "validation", "The title can't be empty.");
  const description = body.description === undefined ? d.description : text("description", body.description);
  const phase1 = cleanPhase1(body.phase1);
  if (body.base_version !== undefined && body.base_version !== null && !Number.isInteger(body.base_version)) {
    throw new ApiError(400, "bad_request", "base_version must be a whole number.");
  }
  const base = typeof body.base_version === "number" ? body.base_version : null;
  if (!(await db.updateDraft(env.DB, id, title, description, phase1, base))) {
    const current = await db.requireDecision(env.DB, id);
    requireStatus(current, "DRAFT", "edit");
    throw new ApiError(409, "stale", "This draft was changed somewhere else after this copy was made.", {
      decision: withProgress(current),
    });
  }
  return json(withProgress(await db.requireDecision(env.DB, id)));
}

async function remove(_request: Request, env: Env, id: string): Promise<Response> {
  const d = await db.requireDecision(env.DB, id);
  requireStatus(d, "DRAFT", "delete");
  await db.deleteDraft(env.DB, id);
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" } });
}

async function privacy(request: Request, env: Env, id: string): Promise<Response> {
  await db.requireDecision(env.DB, id);
  const body = await readJson<{ is_private?: unknown }>(request);
  if (typeof body.is_private !== "boolean") throw new ApiError(400, "bad_request", "is_private must be true or false.");
  await db.setPrivacy(env.DB, id, body.is_private);
  return json(withProgress(await db.requireDecision(env.DB, id)));
}

async function lock(request: Request, env: Env, id: string, ctx: ExecutionContext, after?: AfterLock): Promise<Response> {
  const d = await db.requireDecision(env.DB, id);
  requireStatus(d, "DRAFT", "lock");
  const phase1 = cleanPhase1(d.phase1);
  const problems = lockProblems(phase1, localToday(request));
  if (problems.length) throw new ApiError(422, "validation", problems.join(" "));
  await db.lockDecision(env.DB, id, phase1, phase1.review_date!);
  const locked = await db.requireDecision(env.DB, id);
  if (after) ctx.waitUntil(after(env, locked).catch((e) => console.warn("after-lock task failed", e)));
  return json(withProgress(locked));
}

async function startReview(request: Request, env: Env, id: string): Promise<Response> {
  await db.promoteDue(env.DB, localToday(request));
  const d = await db.requireDecision(env.DB, id);
  requireStatus(d, "LOCKED", "start the review early");
  await db.startReview(env.DB, id);
  return json(withProgress(await db.requireDecision(env.DB, id)));
}

/** Runs after a successful completion (the AI audit, added in Task 6). Returns an error message or null. */
export type AfterComplete = (env: Env, d: Decision) => Promise<string | null>;
/** Runs in the background after locking (storing an embedding, added in Task 6). */
export type AfterLock = (env: Env, d: Decision) => Promise<void>;

const hooks: { afterComplete?: AfterComplete; afterLock?: AfterLock } = {};
export function setDecisionHooks(h: { afterComplete?: AfterComplete; afterLock?: AfterLock }): void {
  Object.assign(hooks, h);
}

async function complete(request: Request, env: Env, id: string): Promise<Response> {
  await db.promoteDue(env.DB, localToday(request));
  const d = await db.requireDecision(env.DB, id);
  requireStatus(d, "PENDING_REVIEW", "complete the review");
  const body = await readJson<{ phase2?: unknown }>(request);
  const phase2 = cleanPhase2(body.phase2);
  const problems = completeProblems(phase2, d.phase1);
  if (problems.length) throw new ApiError(422, "validation", problems.join(" "));
  await db.completeDecision(env.DB, id, phase2);
  let auditError: string | null = null;
  if (hooks.afterComplete) {
    try {
      auditError = await hooks.afterComplete(env, await db.requireDecision(env.DB, id));
    } catch (e) {
      auditError = e instanceof Error ? e.message : String(e);
    }
  }
  return json({ decision: withProgress(await db.requireDecision(env.DB, id)), audit_error: auditError });
}

async function wisdom(_request: Request, env: Env): Promise<Response> {
  return json(await db.listWisdom(env.DB));
}

const ID = "([0-9a-fA-F-]{36})";

export const decisionRoutes: Route[] = [
  { method: "GET", pattern: /^\/api\/decisions$/, handler: (r, e) => list_(r, e) },
  { method: "POST", pattern: /^\/api\/decisions$/, handler: (r, e) => create(r, e) },
  { method: "GET", pattern: new RegExp(`^/api/decisions/${ID}$`), handler: (r, e, _c, p) => get(r, e, p[0]!) },
  { method: "DELETE", pattern: new RegExp(`^/api/decisions/${ID}$`), handler: (r, e, _c, p) => remove(r, e, p[0]!) },
  { method: "PUT", pattern: new RegExp(`^/api/decisions/${ID}/draft$`), handler: (r, e, _c, p) => updateDraft(r, e, p[0]!) },
  { method: "PUT", pattern: new RegExp(`^/api/decisions/${ID}/privacy$`), handler: (r, e, _c, p) => privacy(r, e, p[0]!) },
  {
    method: "POST",
    pattern: new RegExp(`^/api/decisions/${ID}/lock$`),
    handler: (r, e, c, p) => lock(r, e, p[0]!, c, hooks.afterLock),
  },
  {
    method: "POST",
    pattern: new RegExp(`^/api/decisions/${ID}/start-review$`),
    handler: (r, e, _c, p) => startReview(r, e, p[0]!),
  },
  { method: "POST", pattern: new RegExp(`^/api/decisions/${ID}/complete$`), handler: (r, e, _c, p) => complete(r, e, p[0]!) },
  { method: "GET", pattern: /^\/api\/wisdom$/, handler: (r, e) => wisdom(r, e) },
];
