// Task 6: the decision coach, through the real HTTP routes, with a fake Gemini that counts calls.
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findRelated, keywordSimilarity, parseStructure } from "../src/coach";
import { requireDecision } from "../src/db";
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

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const phase1 = (statement: string) => ({
  decision_statement: statement,
  options_considered: ["Move to the design team", "Stay on platform"],
  chosen_option: "Move to the design team",
  reasoning_and_evidence: "Evidence.",
  assumptions: ["Lead stays"],
  success_criteria: "Ship a design.",
  downside_or_regret_check: "Seniority.",
  custom_questions: [],
  review_date: inDays(60),
});
const phase2 = {
  actual_outcome: "Cancelled.",
  assumption_audit: [{ assumption: "Lead stays", held: false, note: "" }],
  blind_spots: "Funding.",
  process_improvements: "Ask about runway.",
  would_decide_again: false,
  would_decide_again_note: "It feels like a mistake.",
};

async function draft(title: string, isPrivate = false, statement = "Move to the design team or stay on platform") {
  const { body } = await api("/api/decisions", { body: { title, description: statement, is_private: isPrivate } });
  await api(`/api/decisions/${body.id}/draft`, { method: "PUT", body: { phase1: phase1(statement) } });
  return body.id as string;
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, ms = 2000): Promise<T | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
}

async function toPending(id: string) {
  expect((await api(`/api/decisions/${id}/lock`, { method: "POST" })).status).toBe(200);
  expect((await api(`/api/decisions/${id}/start-review`, { method: "POST" })).status).toBe(200);
}

describe("Quick Dump structuring", () => {
  it("turns a dictated note into Phase 1 suggestions without saving them", async () => {
    fake = installFakeGemini();
    const { body: d } = await api("/api/decisions", { body: { title: "Quick" } });
    const r = await api(`/api/decisions/${d.id}/structure`, {
      body: { note: "thinking of moving to the design team, the lead is great, worried about seniority" },
      headers: { "X-Local-Date": inDays(0) },
    });
    expect(r.status).toBe(200);
    expect(r.body.suggestion.phase1).toMatchObject({ options_considered: ["Move", "Stay"], chosen_option: "Move" });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.model).toBe("gemini-3.5-flash-lite");
    expect(JSON.stringify(fake.calls[0]!.body)).toContain("<note>");
    const after = await api(`/api/decisions/${d.id}`);
    expect(after.body.phase1.options_considered).toEqual([]); // nothing saved until the user accepts
  });

  it("never invents a chosen option and clamps the review window", () => {
    const s = parseStructure({ options_considered: ["A", "B"], chosen_option: "C", suggested_review_months: 99 }, "2027-01-15");
    expect(s.phase1.chosen_option).toBe("");
    expect(s.phase1.review_date).toBe("2029-01-15");
    expect(parseStructure({ suggested_review_months: "soon" }, "2027-01-15").phase1.review_date).toBe("2027-07-15");
  });

  it("asks for more than a few words", async () => {
    fake = installFakeGemini();
    const { body: d } = await api("/api/decisions", { body: { title: "Short" } });
    expect((await api(`/api/decisions/${d.id}/structure`, { body: { note: "hmm" } })).status).toBe(422);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("triage and challenge", () => {
  it("triages and saves the result with its prompt version", async () => {
    fake = installFakeGemini();
    const id = await draft("Triage me");
    const r = await api(`/api/decisions/${id}/triage`, { method: "POST" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ impact_type: "haircut", category: "career" });
    expect(r.body.triage.prompt_version).toMatch(/^2026-12-19\.v2$/);
    expect(JSON.stringify(fake.calls[0]!.body)).toContain("<decision_log>");
  });

  it("challenges with the balanced model, and the deep model for tattoos", async () => {
    fake = installFakeGemini();
    const id = await draft("Challenge me");
    let r = await api(`/api/decisions/${id}/challenge`, { method: "POST" });
    expect(r.body.challenge.questions).toHaveLength(2);
    expect(fake.calls.at(-1)!.model).toBe("gemini-3.8-flash");
    await env.DB.prepare("UPDATE decisions SET impact_type = 'tattoo' WHERE id = ?1").bind(id).run();
    r = await api(`/api/decisions/${id}/challenge`, { method: "POST" });
    expect(fake.calls.at(-1)!.model).toBe("gemini-4-carbon");
  });
});

describe("privacy: private decisions make zero Gemini calls", () => {
  it("for structuring, triage, challenge, embeddings, related search and the audit", async () => {
    fake = installFakeGemini();
    const id = await draft("Very private", true);
    for (const [path, body] of [
      ["structure", { note: "a long enough private note about this" }],
      ["triage", undefined],
      ["challenge", undefined],
    ] as const) {
      const r = await api(`/api/decisions/${id}/${path}`, { method: "POST", body });
      expect(r.status, path).toBe(403);
      expect(r.body.code).toBe("private");
    }
    expect((await api(`/api/decisions/${id}/lock`, { method: "POST" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 200)); // any background embedding would have run by now
    const related = await api(`/api/decisions/${id}/related`);
    expect(related.status).toBe(200);
    await api(`/api/decisions/${id}/start-review`, { method: "POST" });
    const done = await api(`/api/decisions/${id}/complete`, { body: { phase2 } });
    expect(done.status).toBe(200);
    expect(done.body.audit_error).toContain("private");
    expect((await api(`/api/decisions/${id}/audit`, { method: "POST" })).status).toBe(403);
    const row = await env.DB.prepare("SELECT embedding, ai_audit_json FROM decisions WHERE id = ?1").bind(id).first();
    expect(row).toEqual({ embedding: null, ai_audit_json: null });
    expect(fake.calls).toEqual([]);
  });
});

describe("AI turned off: zero calls, everything still saves", () => {
  it("locks, reviews and completes with no Gemini calls", async () => {
    fake = installFakeGemini();
    await api("/api/settings", { method: "PUT", body: { ai_enabled: false } });
    const id = await draft("AI off");
    expect((await api(`/api/decisions/${id}/triage`, { method: "POST" })).body.code).toBe("ai_disabled");
    await toPending(id);
    const done = await api(`/api/decisions/${id}/complete`, { body: { phase2 } });
    expect(done.status).toBe(200);
    expect(done.body.decision.status).toBe("COMPLETED");
    expect(done.body.audit_error).toContain("turned off");
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.calls).toEqual([]);
    await api("/api/settings", { method: "PUT", body: { ai_enabled: true } });
  });
});

describe("lock, complete and audit", () => {
  it("stores an embedding (with its model) in the background after locking", async () => {
    fake = installFakeGemini();
    const id = await draft("Embed me");
    await api(`/api/decisions/${id}/lock`, { method: "POST" });
    const row = await waitFor(() =>
      env.DB.prepare("SELECT embedding_model FROM decisions WHERE id = ?1 AND embedding IS NOT NULL")
        .bind(id)
        .first<{ embedding_model: string }>(),
    );
    expect(row?.embedding_model).toBe("gemini-embedding-2");
    expect(fake.calls.filter((c) => c.kind === "embed")).toHaveLength(1);
  });

  it("audits on completion and adds the wisdom rule to the library", async () => {
    fake = installFakeGemini();
    const id = await draft("Audit me");
    await toPending(id);
    const r = await api(`/api/decisions/${id}/complete`, { body: { phase2 } });
    expect(r.body.audit_error).toBeNull();
    expect(r.body.decision.audit).toMatchObject({ quadrant: "bad_break", resulting_flag: "blaming_self_for_bad_luck" });
    const wisdom = await api("/api/wisdom");
    expect(wisdom.body.map((w: { rule: string }) => w.rule)).toContain("Before a team move, define failure in numbers.");
    const prompt = JSON.stringify(fake.calls.find((c) => c.kind === "generate")!.body);
    expect(prompt).toContain("phase2");
  });

  it("saves the review even when the audit fails, and the audit can be retried", async () => {
    fake = installFakeGemini({ queue: [] });
    const id = await draft("Audit fails");
    await toPending(id);
    fake.restore();
    fake = installFakeGemini({ queue: [() => Response.json({ error: { message: "boom" } }, { status: 500 })] });
    const r = await api(`/api/decisions/${id}/complete`, { body: { phase2 } });
    expect(r.status).toBe(200);
    expect(r.body.decision.status).toBe("COMPLETED");
    expect(r.body.decision.audit).toBeNull();
    expect(r.body.audit_error).toContain("boom");
    const retry = await api(`/api/decisions/${id}/audit`, { method: "POST" });
    expect(retry.status).toBe(200);
    expect(retry.body.audit.wisdom_rule).toBeTruthy();
  });
});

describe("past lessons", () => {
  it("finds similar reviewed decisions by embedding, and skips vectors from another embedding model", async () => {
    fake = installFakeGemini();
    const team = await draft("Join the design team", false, "Move to the design team or stay on platform");
    const car = await draft("Buy a car", false, "Lease an electric car or buy a used hatchback");
    for (const id of [team, car]) {
      await api(`/api/decisions/${id}/lock`, { method: "POST" });
      await waitFor(() => env.DB.prepare("SELECT 1 AS ok FROM decisions WHERE id = ?1 AND embedding IS NOT NULL").bind(id).first());
      await api(`/api/decisions/${id}/start-review`, { method: "POST" });
      await api(`/api/decisions/${id}/complete`, { body: { phase2 } });
    }
    const current = await draft("Design team again?", false, "Should I move to the design team");
    const r = await api(`/api/decisions/${current}/related`);
    expect(r.status).toBe(200);
    expect(r.body.method).toBe("embedding");
    // Other tests in this file left similar decisions behind, so look at every match, not just the top 3.
    const d = await requireDecision(env.DB, current);
    let all = await findRelated(env, d, 100);
    const teamMatch = all.lessons.find((l) => l.decision_id === team);
    const carMatch = all.lessons.find((l) => l.decision_id === car);
    expect(teamMatch?.matched_by).toBe("embedding");
    expect(teamMatch!.similarity).toBeGreaterThan(carMatch?.similarity ?? 0);

    // Pretend the team decision was embedded by an older model: it must not be compared by vector.
    await env.DB.prepare("UPDATE decisions SET embedding_model = 'old-embedding-model' WHERE id = ?1").bind(team).run();
    all = await findRelated(env, d, 100);
    expect(all.lessons.find((l) => l.decision_id === team)?.matched_by).toBe("keyword");
  });

  it("uses keyword matching only (no Gemini call) for a private decision", async () => {
    fake = installFakeGemini();
    const current = await draft("Private design question", true, "Should I move to the design team");
    const r = await api(`/api/decisions/${current}/related`);
    expect(r.body.method).toContain("private");
    expect(fake.calls).toEqual([]);
  });

  it("keyword similarity prefers related decisions", () => {
    const a = "Should I move to the design team at work?";
    expect(keywordSimilarity(a, "Moving teams: join the design team or stay")).toBeGreaterThan(
      keywordSimilarity(a, "Buy a used car or lease a new one"),
    );
  });
});
