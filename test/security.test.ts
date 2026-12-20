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

describe("passphrase configuration", () => {
  for (const placeholder of ["use-a-long-random-passphrase-here", "copper-lantern-brisk-oatmeal-harbor"]) {
    it(`[SEC-02] refuses to run with the published placeholder passphrase "${placeholder}"`, async () => {
      const req = new Request(`${ORIGIN}/api/auth/login`, {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": "100.64.1.1" },
        body: JSON.stringify({ passphrase: placeholder }),
      });
      const res = await worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, { ...env, APP_PASSPHRASE: placeholder }, createExecutionContext());
      expect(res.status).toBe(503);
    });
  }
});

describe("sessions", () => {
  it("[holds] logout deletes the session server-side; the old cookie stops working", async () => {
    const cookie = await signIn("100.64.2.1");
    expect((await call("/api/decisions", { cookie })).status).toBe(200);
    expect((await call("/api/auth/logout", { method: "POST", cookie })).status).toBe(200);
    expect((await call("/api/decisions", { cookie })).status).toBe(401);
  });

  it("[holds] an attacker-chosen cookie value never becomes a session (no fixation)", async () => {
    const fixed = "dl_session=attacker-chosen-value";
    const res = await call("/api/auth/login", { body: { passphrase: PASSPHRASE }, ip: "100.64.2.2", cookie: fixed });
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).not.toContain("attacker-chosen-value");
    expect((await call("/api/decisions", { cookie: fixed })).status).toBe(401);
  });

  it("[holds] an expired session is refused", async () => {
    const cookie = await signIn("100.64.2.3");
    const token = cookie.split("=")[1]!;
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    await env.DB.prepare("UPDATE sessions SET expires_at = 1 WHERE token_hash = ?1").bind(hash).run();
    expect((await call("/api/decisions", { cookie })).status).toBe(401);
  });

  it("[SEC-06] rotating APP_PASSPHRASE signs out sessions created under the old passphrase", async () => {
    const cookie = await signIn("100.64.2.4");
    const req = new Request(`${ORIGIN}/api/decisions`, { headers: { Cookie: cookie, "CF-Connecting-IP": "100.64.2.4" } });
    const res = await worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, { ...env, APP_PASSPHRASE: "a completely new passphrase after a stolen phone" }, createExecutionContext());
    expect(res.status).toBe(401);
  });

  it("[holds] unknown routes don't reveal route names when signed out", async () => {
    for (const [method, path] of [["GET", "/api/nope"], ["DELETE", "/api/settings"], ["GET", "/api/decisions"]] as const) {
      const res = await call(path, { method });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Please sign in.", code: "signed_out" });
    }
  });
});

describe("cross-site requests", () => {
  it("[holds] Origin: null and foreign origins are refused", async () => {
    const cookie = await signIn("100.64.3.1");
    for (const origin of ["null", "https://evil.example", `${ORIGIN}.evil.example`]) {
      expect((await call("/api/decisions", { body: { title: "x" }, cookie, origin })).status).toBe(403);
    }
  });

  it("[SEC-09] a request without Origin but marked Sec-Fetch-Site: cross-site is refused", async () => {
    const cookie = await signIn("100.64.3.2");
    const res = await call("/api/decisions", { body: { title: "x" }, cookie, origin: null, headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------- import / settings boundaries

describe("import", () => {
  it("[SEC-05] a non-string category or wisdom_rule is skipped, not a 500 that aborts the batch", async () => {
    const cookie = await signIn("100.64.4.1");
    const good = exported({ status: "DRAFT", title: "good one" });
    const bad = exported({ status: "DRAFT", category: { a: 1 } });
    const res = await call("/api/import", { body: importBody([good, bad]), cookie });
    expect(res.status).toBe(200);
    expect((await call(`/api/decisions/${good.id}`, { cookie })).status).toBe(200);
  });

  it("[SEC-05] an imported audit is validated like a Gemini audit (key_lessons is a list, quadrant is known)", async () => {
    const cookie = await signIn("100.64.4.2");
    const d = exported({ status: "COMPLETED", completed_at: "2020-02-01T00:00:00Z", phase2: P2, audit: { quadrant: "<img src=x>", wisdom_rule: "r" } });
    expect((await call("/api/import", { body: importBody([d]), cookie })).status).toBe(200);
    const got = await (await call(`/api/decisions/${d.id}`, { cookie })).json<{ audit: Record<string, unknown> | null }>();
    if (got.audit) {
      expect(Array.isArray(got.audit.key_lessons)).toBe(true);
      expect(["earned_win", "dumb_luck", "bad_break", "deserved_loss", "mixed"]).toContain(got.audit.quadrant);
    }
  });

  it("[SEC-04] locked_at must be an ISO timestamp not in the future and not after the review date", async () => {
    const cookie = await signIn("100.64.4.3");
    const garbage = exported({ locked_at: "<img src=x onerror=alert(1)>" });
    const future = exported({ locked_at: "2999-01-01T00:00:00Z", phase1: { ...P1, review_date: "2998-01-01" } });
    const after = exported({ locked_at: "2021-01-01T00:00:00Z" }); // review_date 2020-01-01
    const res = await (await call("/api/import", { body: importBody([garbage, future, after]), cookie })).json<{
      imported: { decisions: number };
    }>();
    expect(res.imported.decisions).toBe(0);
  });

  it("[SEC-10] a case-variant of an existing id is treated as the same decision", async () => {
    const cookie = await signIn("100.64.4.4");
    const d = exported({});
    await call("/api/import", { body: importBody([d]), cookie });
    const twin = { ...d, id: d.id.toUpperCase(), title: "rewritten after the fact" };
    const res = await (await call("/api/import", { body: importBody([twin]), cookie })).json<{ imported: { decisions: number } }>();
    expect(res.imported.decisions).toBe(0);
  });

  it("[holds] import never overwrites an existing decision with the same id", async () => {
    const cookie = await signIn("100.64.4.5");
    const d = exported({});
    await call("/api/import", { body: importBody([d]), cookie });
    const res = await (
      await call("/api/import", {
        body: importBody([{ ...d, title: "changed", status: "COMPLETED", completed_at: "2020-02-01T00:00:00Z", phase2: P2 }]),
        cookie,
      })
    ).json<{ imported: { decisions: number } }>();
    expect(res.imported.decisions).toBe(0);
    const got = await (await call(`/api/decisions/${d.id}`, { cookie })).json<{ title: string; status: string }>();
    expect(got.title).toBe("imported");
  });

  it("[holds] imported settings can't set GEMINI_BASE_URL or smuggle bad model ids", async () => {
    const cookie = await signIn("100.64.4.6");
    const settings = [
      { key: "GEMINI_BASE_URL", value: '"http://evil.example/v1beta"', updated_at: "x" },
      { key: "model_overrides", value: '{"fast":"../../evil?key=","deep":"a%2Fb","balanced":"gemini-ok"}', updated_at: "x" },
    ];
    expect((await call("/api/import", { body: importBody([], { settings }), cookie })).status).toBe(200);
    const s = await (await call("/api/settings", { cookie })).json<{ models: Record<string, string> }>();
    expect(s.models.fast).toBe(env.GEMINI_MODEL_FAST);
    expect(s.models.deep).toBe(env.GEMINI_MODEL_DEEP);
    expect(s.models.balanced).toBe("gemini-ok");
    expect(JSON.stringify(s)).not.toContain("evil");
  });

  it("[SEC-11] import ignores settings keys the app doesn't know", async () => {
    const cookie = await signIn("100.64.4.7");
    const settings = Array.from({ length: 30 }, (_, i) => ({ key: `junk-${i}`, value: '"x"', updated_at: "x" }));
    await call("/api/import", { body: importBody([], { settings }), cookie });
    const { n } = (await env.DB.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'junk-%'").first<{ n: number }>())!;
    expect(n).toBe(0);
  });
});

describe("settings", () => {
  it("[holds] PUT /api/settings rejects path-traversal and query-string model ids and ignores base-URL fields", async () => {
    const cookie = await signIn("100.64.5.1");
    for (const bad of ["../../x", "a/b", "gemini?key=1", "gemini%2F..", "gemini#x", "Gemini", "<img>"]) {
      const res = await call("/api/settings", { method: "PUT", body: { model_overrides: { fast: bad } }, cookie });
      expect(res.status, bad).toBe(400);
    }
    const res = await call("/api/settings", { method: "PUT", body: { GEMINI_BASE_URL: "http://evil.example" }, cookie });
    expect(JSON.stringify(await res.json())).not.toContain("evil");
  });
});

// ---------------------------------------------------------------- Markdown renderer

describe("markdown.js", () => {
  const html = (s: string) => renderMarkdown(s) as string;

  it("[holds] no raw HTML, javascript: links or attribute breakout", () => {
    const out = html(
      [
        "[x](javascript:alert(1))",
        '[q](https://a.example/" onmouseover="alert(2))',
        "<img src=x onerror=alert(3)> <svg onload=alert(4)>",
        "&lt;b&gt; &#60;i&#62;",
        "```\n<script>alert(5)</script>\n```",
        "- [d](data:text/html,<script>alert(6)</script>)",
      ].join("\n\n"),
    );
    expect(out).not.toMatch(/<(img|svg|script|iframe)\b/i);
    expect(out).not.toMatch(/href="(?!https?:)/i);
    expect(out).not.toMatch(/"\s*onmouseover=/i);
    for (const a of out.match(/<a [^>]*>/g) ?? []) expect(a).toContain('rel="noopener noreferrer"');
  });

  it("[SEC-12] inline formatting is not applied inside link URLs", () => {
    const out = html("[a](https://e.example/**y**) [b](https://e.example/`c`) [c](https://e.example/_d_)");
    for (const href of out.match(/href="[^"]*"/g) ?? []) expect(href).not.toMatch(/<|\u0000/);
  });
});

describe("request bodies (CHAOS-10)", () => {
  it("a JSON null, array, number or string body is a 400, not a 500", async () => {
    const cookie = await signIn("100.64.9.1");
    for (const body of [null, [], 42, "text"]) {
      for (const [method, path] of [["POST", "/api/decisions"], ["PUT", "/api/settings"], ["POST", "/api/chat/threads"]] as const) {
        const res = await call(path, { method, cookie, body });
        expect(res.status, `${method} ${path} with ${JSON.stringify(body)}`).toBe(400);
      }
    }
  });
});

describe("session renewal (REL-006)", () => {
  it("a session used after a day away is extended to a full 180 days again", async () => {
    const cookie = await signIn("100.64.9.2");
    const token = cookie.split("=")[1]!;
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const day = 86_400_000;
    await env.DB.prepare("UPDATE sessions SET last_seen = ?2, expires_at = ?3 WHERE token_hash = ?1")
      .bind(hash, Date.now() - 2 * day, Date.now() + day)
      .run();
    expect((await call("/api/decisions", { cookie })).status).toBe(200);
    const row = (await env.DB.prepare("SELECT last_seen, expires_at FROM sessions WHERE token_hash = ?1").bind(hash).first<{
      last_seen: number;
      expires_at: number;
    }>())!;
    expect(row.last_seen).toBeGreaterThan(Date.now() - 60_000);
    expect(row.expires_at).toBeGreaterThan(Date.now() + 179 * day);
  });
});

describe("import limits (CHAOS-8)", () => {
  it("a decision whose context is over the edit limit is skipped, so it can't become an unsaveable draft", async () => {
    const cookie = await signIn("100.64.9.3");
    const d = exported({ status: "DRAFT", description: "d".repeat(20_000) });
    const res = await (await call("/api/import", { body: importBody([d]), cookie })).json<{ imported: { decisions: number }; skipped: { reason: string }[] }>();
    expect(res.imported.decisions).toBe(0);
    expect(res.skipped[0]?.reason).toContain("longer than");
  });
});
