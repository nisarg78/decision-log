// Security regression tests, promoted from the red-team audit (audit/security.md).
// Each test names the finding it guards (SEC-xx); "[holds]" tests guard behaviour that was already right.
import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { renderMarkdown } from "../public/js/markdown.js";
import { call, PASSPHRASE, signIn } from "./helpers";

const ORIGIN = "https://decision-log.test";
const wrong = (ip: string, i = 0) => call("/api/auth/login", { body: { passphrase: `guess-${i}` }, ip });
const right = (ip: string) => call("/api/auth/login", { body: { passphrase: PASSPHRASE }, ip });
const bucket = (b: string) =>
  env.DB.prepare("SELECT failures, window_start, locked_until FROM login_attempts WHERE bucket = ?1")
    .bind(b)
    .first<{ failures: number; window_start: number; locked_until: number }>();

const P1 = {
  decision_statement: "s",
  options_considered: ["a", "b"],
  chosen_option: "a",
  reasoning_and_evidence: "r",
  assumptions: ["x"],
  success_criteria: "c",
  downside_or_regret_check: "d",
  custom_questions: [],
  review_date: "2020-01-01",
};
const P2 = {
  actual_outcome: "o",
  assumption_audit: [{ assumption: "x", held: true, note: "" }],
  blind_spots: "b",
  process_improvements: "p",
  would_decide_again: true,
  would_decide_again_note: "",
};
function exported(over: Record<string, unknown>) {
  return {
    id: crypto.randomUUID(),
    title: "imported",
    description: "",
    status: "LOCKED",
    is_private: false,
    created_at: "2020-01-01T00:00:00Z",
    updated_at: "2020-01-01T00:00:00Z",
    locked_at: "2019-06-01T00:00:00Z",
    review_date: "2020-01-01",
    completed_at: null,
    phase1: P1,
    phase2: null,
    ...over,
  };
}
const importBody = (decisions: unknown[], extra: Record<string, unknown> = {}) => ({
  format: "decision-log-export",
  version: 1,
  decisions,
  chat_threads: [],
  chat_messages: [],
  settings: [],
  ...extra,
});

// Each test starts with clean throttle counters so one test's lockout can't leak into the next.
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM login_attempts").run();
});

// ---------------------------------------------------------------- auth & throttling

describe("throttling", () => {
  it("[SEC-01] concurrent wrong guesses from one IP cannot exceed PER_IP_MAX evaluations", async () => {
    const ip = "198.51.100.200";
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => wrong(ip, i)));
    const evaluated = results.filter((r) => r.status === 401).length;
    // 10 is PER_IP_MAX; every 401 is one passphrase guess that was actually checked.
    expect(evaluated).toBeLessThanOrEqual(10);
  });

  it("[SEC-01] every evaluated wrong guess is counted (no lost updates)", async () => {
    const ip = "198.51.100.201";
    const before = (await bucket("global"))?.failures ?? 0;
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => wrong(ip, i)));
    const evaluated = results.filter((r) => r.status === 401).length;
    expect((await bucket(`ip:${ip}`))?.failures).toBe(evaluated);
    expect(((await bucket("global"))?.failures ?? 0) - before).toBe(evaluated);
  });

  it("[SEC-03] once the global cooldown has expired, a single wrong guess does not re-lock everyone", async () => {
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO login_attempts (bucket, failures, window_start, locked_until) VALUES ('global', 100, ?1, ?2) ON CONFLICT (bucket) DO UPDATE SET failures = 100, window_start = ?1, locked_until = ?2",
    )
      .bind(now - 20 * 60_000, now - 1000)
      .run();
    await wrong("192.0.2.77");
    // The owner, on a clean network, should be able to sign in.
    expect((await right("100.64.0.9")).status).toBe(200);
  });

  it("[SEC-08] stale login_attempts rows (one per attacking IP) are pruned", async () => {
    const old = Date.now() - 24 * 3_600_000;
    const stmts = Array.from({ length: 50 }, (_, i) =>
      env.DB.prepare("INSERT OR REPLACE INTO login_attempts (bucket, failures, window_start, locked_until) VALUES (?1, 1, ?2, 0)").bind(
        `ip:203.0.113.${i}`,
        old,
      ),
    );
    await env.DB.batch(stmts);
    expect((await right("100.64.0.10")).status).toBe(200);
    const { n } = (await env.DB.prepare("SELECT count(*) AS n FROM login_attempts WHERE window_start < ?1").bind(old + 1).first<{ n: number }>())!;
    expect(n).toBe(0);
  });
});

