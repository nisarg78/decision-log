// REL scratch: import stores AI fields (audit, triage, challenge, category) without validating their shape.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { importData } from "../../src/export";
import { requireDecision } from "../../src/db";

const id = "33333333-3333-3333-3333-333333333333";
const phase1 = {
  decision_statement: "s", options_considered: ["a", "b"], chosen_option: "a", reasoning_and_evidence: "r",
  assumptions: ["x"], success_criteria: "c", downside_or_regret_check: "d", custom_questions: [], review_date: "2027-01-01",
};
const phase2 = { actual_outcome: "o", assumption_audit: [{ assumption: "x", held: true, note: "" }], blind_spots: "b", process_improvements: "p", would_decide_again: true, would_decide_again_note: "" };

describe("import shape validation", () => {
  it("accepts a completed decision whose audit lacks key_lessons, and a non-object triage", async () => {
    const r = await importData(env.DB2, {
      format: "decision-log-export", version: 1, exported_at: "x",
      decisions: [{ id, title: "t", description: "", status: "COMPLETED", created_at: "2026-01-01T00:00:00Z",
        locked_at: "2026-01-01T00:00:00Z", completed_at: "2026-02-01T00:00:00Z", phase1, phase2,
        audit: { wisdom_rule: "Rule from a hand-edited backup" }, triage: 42, category: "not-a-category", wisdom_category: 7 }],
      chat_threads: [], chat_messages: [], settings: [],
    });
    const d = await requireDecision(env.DB2, id);
    console.log("REL-IMPORT", JSON.stringify({ imported: r.imported, skipped: r.skipped, audit: d.audit, triage: d.triage, category: d.category, wisdom_category: d.wisdom_category }));
    expect(r.imported.decisions).toBe(1);
    expect((d.audit as unknown as { key_lessons?: unknown }).key_lessons).toBeUndefined();
  });
});
