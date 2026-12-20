// Task 4: the decisions API and its state machine (ported from the v1 Rust tests).
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { api as rawApi, type CallOptions, signIn } from "./helpers";

let cookie = "";
beforeAll(async () => {
  cookie = await signIn();
  // These tests cover the plain state machine; the coach has its own tests.
  await rawApi("/api/settings", { method: "PUT", body: { ai_enabled: false }, cookie });
});

const api = (path: string, opts: CallOptions = {}) => rawApi(path, { ...opts, cookie });

function inDays(n: number): string {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}

export function fullPhase1(statement = "Move to design or stay") {
  return {
    decision_statement: statement,
    options_considered: ["Move to the design team", "Stay on the platform team", "  "],
    chosen_option: "Move to the design team",
    reasoning_and_evidence: "Two design projects went well; manager supports it.",
    assumptions: ["The design lead stays", "My skills transfer"],
    success_criteria: "Shipping a design I lead within 6 months.",
    downside_or_regret_check: "I lose seniority on platform.",
    custom_questions: [{ question: "What would my mentor say?", answer: "Go for it." }],
    review_date: inDays(90),
  };
}

export const phase2 = {
  actual_outcome: "The project was cancelled after 4 months.",
  assumption_audit: [
    { assumption: "The design lead stays", held: false, note: "She left in month two." },
    { assumption: "My skills transfer", held: true, note: "" },
  ],
  blind_spots: "Didn't check the team's funding.",
  process_improvements: "Ask about budget runway before moving.",
  would_decide_again: true,
  would_decide_again_note: "Reasoning was sound given what I knew.",
};

async function createLocked(title = "Locked one"): Promise<string> {
  const { body: d } = await api("/api/decisions", { body: { title, description: "x" } });
  await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: fullPhase1() } });
  const { status } = await api(`/api/decisions/${d.id}/lock`, { method: "POST" });
  expect(status).toBe(200);
  return d.id;
}

describe("lifecycle", () => {
  it("goes DRAFT -> LOCKED -> PENDING_REVIEW -> COMPLETED with every guard in place", async () => {
    let r = await api("/api/decisions", { body: { title: "Switch teams?", description: "Move to design or stay" } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: "DRAFT", is_private: false, lock_progress: { done: 1, total: 7 } });
    const id = r.body.id as string;

    r = await api(`/api/decisions/${id}/lock`, { method: "POST" });
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/two options.*review date/s);

    r = await api(`/api/decisions/${id}/draft`, { method: "PUT", body: { phase1: fullPhase1() } });
    expect(r.status).toBe(200);
    expect(r.body.phase1.options_considered).toHaveLength(2);
    expect(r.body.lock_progress).toEqual({ done: 7, total: 7 });

    r = await api(`/api/decisions/${id}/lock`, { method: "POST" });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("LOCKED");
    expect(r.body.locked_at).toMatch(/Z$/);

    // Phase 1 is read-only now.
    r = await api(`/api/decisions/${id}/draft`, { method: "PUT", body: { phase1: fullPhase1("rewritten") } });
    expect(r.status).toBe(409);
    expect((await api(`/api/decisions/${id}`, { method: "DELETE" })).status).toBe(409);
    expect((await api(`/api/decisions/${id}/complete`, { body: { phase2 } })).status).toBe(409);

    r = await api(`/api/decisions/${id}/start-review`, { method: "POST" });
    expect(r.body.status).toBe("PENDING_REVIEW");

    r = await api(`/api/decisions/${id}/complete`, { body: { phase2: { ...phase2, actual_outcome: "" } } });
    expect(r.status).toBe(422);
    expect(r.body.error).toContain("what actually happened");

    r = await api(`/api/decisions/${id}/complete`, { body: { phase2 } });
    expect(r.status).toBe(200);
    expect(r.body.decision.status).toBe("COMPLETED");
    expect(r.body.decision.phase1.decision_statement).toBe("Move to design or stay");
    expect(r.body.audit_error).toBe("AI is turned off in Settings.");

    expect((await api(`/api/decisions/${id}/complete`, { body: { phase2 } })).status).toBe(409);
  });

  it("refuses a chosen option that isn't one of the options", async () => {
    const { body: d } = await api("/api/decisions", { body: { title: "Mismatch" } });
    await api(`/api/decisions/${d.id}/draft`, {
      method: "PUT",
      body: { phase1: { ...fullPhase1(), chosen_option: "Something else" } },
    });
    const r = await api(`/api/decisions/${d.id}/lock`, { method: "POST" });
    expect(r.status).toBe(422);
    expect(r.body.error).toContain("must be one of your options");
  });

  it("requires every assumption to be checked at review", async () => {
    const id = await createLocked("Assumptions");
    await api(`/api/decisions/${id}/start-review`, { method: "POST" });
    const r = await api(`/api/decisions/${id}/complete`, {
      body: { phase2: { ...phase2, assumption_audit: [phase2.assumption_audit[0]] } },
    });
    expect(r.status).toBe(422);
    expect(r.body.error).toContain("Mark every Phase 1 assumption");
  });
});

describe("review dates", () => {
  it("opens a locked decision for review on its review date, in the user's local date", async () => {
    const { body: d } = await api("/api/decisions", { body: { title: "Due tomorrow" } });
    await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: { ...fullPhase1(), review_date: inDays(1) } } });
    expect((await api(`/api/decisions/${d.id}/lock`, { method: "POST", headers: { "X-Local-Date": inDays(0) } })).status).toBe(200);
    let r = await api(`/api/decisions/${d.id}`, { headers: { "X-Local-Date": inDays(0) } });
    expect(r.body.status).toBe("LOCKED");
    // Tomorrow on the phone (within the trusted one-day window): the review opens.
    r = await api(`/api/decisions/${d.id}`, { headers: { "X-Local-Date": inDays(1) } });
    expect(r.body.status).toBe("PENDING_REVIEW");
    // The lock triggers are still in place.
    const triggers = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger'").first<{ n: number }>();
    expect(triggers?.n).toBe(10);
  });

  it("ignores a local date more than a day away from UTC", async () => {
    const { body: d } = await api("/api/decisions", { body: { title: "Far date" } });
    await api(`/api/decisions/${d.id}/draft`, {
      method: "PUT",
      body: { phase1: { ...fullPhase1(), review_date: inDays(3) } },
    });
    // A phone claiming it's 10 days later can't make a 3-day-out review date count as past.
    const r = await api(`/api/decisions/${d.id}/lock`, { method: "POST", headers: { "X-Local-Date": inDays(10) } });
    expect(r.status).toBe(200);
  });

  it("refuses a review date of today or earlier", async () => {
    const { body: d } = await api("/api/decisions", { body: { title: "Past" } });
    await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: { ...fullPhase1(), review_date: inDays(0) } } });
    const r = await api(`/api/decisions/${d.id}/lock`, { method: "POST", headers: { "X-Local-Date": inDays(0) } });
    expect(r.status).toBe(422);
    expect(r.body.error).toContain("future");
  });
});

describe("privacy toggle", () => {
  it("marks a decision private and clears any stored embedding", async () => {
    const id = await createLocked("Secret");
    await env.DB.prepare("UPDATE decisions SET embedding = '[0.1,0.2]', embedding_model = 'm' WHERE id = ?1").bind(id).run();
    let r = await api(`/api/decisions/${id}`);
    expect(r.body.has_embedding).toBe(true);
    r = await api(`/api/decisions/${id}/privacy`, { method: "PUT", body: { is_private: true } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ is_private: true, has_embedding: false, status: "LOCKED" });
    r = await api(`/api/decisions/${id}/privacy`, { method: "PUT", body: { is_private: "yes" } });
    expect(r.status).toBe(400);
  });

  it("can create a decision as private from the start", async () => {
    const r = await api("/api/decisions", { body: { title: "Private from the start", is_private: true } });
    expect(r.body.is_private).toBe(true);
  });
});

describe("bad input", () => {
  it("rejects empty or oversized titles, bad dates, unknown ids and statuses", async () => {
    expect((await api("/api/decisions", { body: { title: "   " } })).status).toBe(422);
    const long = await api("/api/decisions", { body: { title: "x".repeat(201) } });
    expect(long.status).toBe(422);
    // The message names the field the way the app does, not its internal key (CHAOS-8).
    expect(long.body).toMatchObject({ code: "too_long", error: "The title is too long: at most 200 characters." });
    expect((await api("/api/decisions", { body: { title: 42 } })).status).toBe(400);
    const { body: d } = await api("/api/decisions", { body: { title: "ok" } });
    const bad = await api(`/api/decisions/${d.id}/draft`, {
      method: "PUT",
      body: { phase1: { review_date: "next tuesday" } },
    });
    expect(bad.status).toBe(400);
    const notDate = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: { review_date: "2027-02-30" } } });
    expect(notDate.status).toBe(400);
    expect((await api(`/api/decisions/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await api("/api/decisions?status=nonsense")).status).toBe(400);
    expect((await api("/api/decisions", { method: "POST", headers: { "Content-Type": "application/json" } })).status).toBe(400);
    // Drafts can be deleted.
    expect((await api(`/api/decisions/${d.id}`, { method: "DELETE" })).status).toBe(204);
  });

  it("filters the list by status", async () => {
    const r = await api("/api/decisions?status=locked");
    expect(r.status).toBe(200);
    expect(r.body.every((d: { status: string }) => d.status === "LOCKED")).toBe(true);
  });

  it("lists wisdom (empty until audits exist)", async () => {
    const r = await api("/api/wisdom");
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body)).toBe(true);
  });
});
