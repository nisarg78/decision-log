// CHAOS-2 (P0): a stale copy of a draft (an offline phone, a second tab) must never silently
// overwrite newer edits on the server.
import { beforeAll, describe, expect, it } from "vitest";
import { api as rawApi, type CallOptions, signIn } from "./helpers";

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const fullPhase1 = (statement: string) => ({
  decision_statement: statement,
  options_considered: ["Rent near the office", "Stay"],
  chosen_option: "Rent near the office",
  reasoning_and_evidence: "Commute is two hours a day.",
  assumptions: ["I keep working in the office"],
  success_criteria: "Commute under 30 minutes.",
  downside_or_regret_check: "Breaking the lease early.",
  custom_questions: [],
  review_date: inDays(90),
});
let cookie = "";
const api = (path: string, opts: CallOptions = {}) => rawApi(path, { ...opts, cookie });
beforeAll(async () => {
  cookie = await signIn();
});

type D = { id: string; version: number; title: string; phase1: { decision_statement: string }; status: string };

async function newDraft(): Promise<D> {
  const r = await api("/api/decisions", { method: "POST", body: { title: "Versioned" } });
  expect(r.status).toBe(201);
  return r.body as D;
}

describe("versioned draft saves", () => {
  it("starts at version 0 and every save bumps it", async () => {
    const d = await newDraft();
    expect(d.version).toBe(0);
    const a = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: fullPhase1("one"), base_version: 0 } });
    expect(a.status).toBe(200);
    expect((a.body as D).version).toBe(1);
    const b = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: fullPhase1("two"), base_version: 1 } });
    expect((b.body as D).version).toBe(2);
  });

  it("refuses a save based on an old version with 409 stale, returns the newer copy, and changes nothing", async () => {
    const d = await newDraft();
    // The laptop saves first (version 0 -> 1)...
    await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { title: "Laptop", phase1: fullPhase1("laptop edit"), base_version: 0 } });
    // ...then the phone, which was offline, syncs its edit that was also based on version 0.
    const phone = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { title: "Phone", phase1: fullPhase1("phone edit"), base_version: 0 } });
    expect(phone.status).toBe(409);
    const body = phone.body as { code: string; decision: D };
    expect(body.code).toBe("stale");
    expect(body.decision.title).toBe("Laptop");
    expect(body.decision.version).toBe(1);
    const now = (await api(`/api/decisions/${d.id}`)).body as D;
    expect(now.title).toBe("Laptop");
    expect(now.phase1.decision_statement).toBe("laptop edit");
  });

  it("two racing saves from the same version: exactly one wins", async () => {
    const d = await newDraft();
    const [a, b] = await Promise.all([
      api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { title: "Tab A", phase1: fullPhase1("A"), base_version: 0 } }),
      api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { title: "Tab B", phase1: fullPhase1("B"), base_version: 0 } }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it("keeping this copy after a conflict means saving again against the newer version", async () => {
    const d = await newDraft();
    await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { title: "Laptop", phase1: fullPhase1("laptop"), base_version: 0 } });
    const again = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { title: "Phone wins", phase1: fullPhase1("phone"), base_version: 1 } });
    expect(again.status).toBe(200);
    expect((again.body as D).title).toBe("Phone wins");
  });

  it("a stale save to a draft that has since been locked is the usual 409 conflict, not stale", async () => {
    const d = await newDraft();
    await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: fullPhase1("ready"), base_version: 0 } });
    expect((await api(`/api/decisions/${d.id}/lock`, { method: "POST" })).status).toBe(200);
    const late = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: fullPhase1("late"), base_version: 0 } });
    expect(late.status).toBe(409);
    expect((late.body as { code: string }).code).toBe("conflict");
  });

  it("rejects a non-integer base_version", async () => {
    const d = await newDraft();
    const r = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: fullPhase1("x"), base_version: "0" } });
    expect(r.status).toBe(400);
  });
});

describe("lock progress (REL-004)", () => {
  it("counts the same 7 rules as locking: a past review date or an unlisted choice isn't done", async () => {
    const d = await newDraft();
    const ok = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: fullPhase1("ready"), base_version: 0 } });
    expect((ok.body as { lock_progress: { done: number } }).lock_progress.done).toBe(7);
    const past = { ...fullPhase1("ready"), review_date: "2020-01-01" };
    const r1 = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: past, base_version: 1 } });
    expect((r1.body as { lock_progress: { done: number } }).lock_progress.done).toBe(6);
    const unlisted = { ...fullPhase1("ready"), chosen_option: "Something else" };
    const r2 = await api(`/api/decisions/${d.id}/draft`, { method: "PUT", body: { phase1: unlisted, base_version: 2 } });
    expect((r2.body as { lock_progress: { done: number } }).lock_progress.done).toBeLessThan(7);
  });
});
