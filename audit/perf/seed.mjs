#!/usr/bin/env node
// perf-profiler seeding script. Builds a realistic heavy DB on a local `wrangler dev` through the real API:
//   200 decisions: 40 DRAFT, 60 LOCKED, 20 PENDING_REVIEW, 80 COMPLETED (audited by the fake Gemini), ~12% private
//   50 chat threads + 1,000 chat messages (incl. long 5-20 KB Markdown replies) via /api/import (2 requests)
// Usage: node audit/perf/seed.mjs http://127.0.0.1:8702
const BASE = process.argv[2] ?? "http://127.0.0.1:8702";
const PASS = process.env.PASS ?? "use-a-long-random-passphrase-here";
let cookie = "";

function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const rand = rng(42);
const pick = (a) => a[Math.floor(rand() * a.length)];
const uuid = () => crypto.randomUUID();

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Origin: BASE, Cookie: cookie, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return { res, body: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
}

const TOPICS = [
  ["career", "Move to the platform team", ["Move to platform", "Stay on product", "Ask for a 6-month rotation"]],
  ["finance", "Refinance the mortgage", ["Refinance at a fixed rate", "Keep the variable rate", "Overpay instead"]],
  ["product", "Rewrite the billing service", ["Rewrite in Go", "Refactor incrementally", "Buy a billing SaaS"]],
  ["personal", "Train for a marathon", ["Sign up for spring marathon", "Do a half first", "Skip running this year"]],
  ["health", "Switch to a standing desk", ["Buy a standing desk", "Use a converter", "Keep the chair and walk more"]],
  ["relationships", "Move closer to family", ["Move to Leeds", "Stay in London", "Visit monthly instead"]],
  ["career", "Accept the Berlin job offer", ["Accept Berlin", "Decline and stay", "Negotiate remote"]],
  ["finance", "Invest the bonus", ["Index fund", "Pay down loan", "Emergency fund"]],
  ["product", "Launch the mobile app in beta", ["Public beta", "Private beta", "Wait a quarter"]],
  ["personal", "Learn Japanese", ["Evening classes", "App only", "Immersion trip"]],
];
const WORDS = "evidence assumption runway quarterly churn retention latency hiring budget savings commute schedule family team manager stakeholders roadmap deadline risk upside downside regret confidence data survey interview benchmark pilot trial cohort metric baseline target revenue cost margin burnout energy sleep focus deep work learning mentor network reputation promotion equity salary rent mortgage interest inflation".split(" ");
const sentence = (n) => Array.from({ length: n }, () => pick(WORDS)).join(" ") + ".";
const para = (sentences, words = 14) => Array.from({ length: sentences }, () => sentence(words)).join(" ");

function phase1For(i, reviewDate) {
  const [_cat, title, opts] = TOPICS[i % TOPICS.length];
  return {
    decision_statement: `${title} (${i}). ${para(2)}`,
    options_considered: opts,
    chosen_option: opts[i % opts.length],
    reasoning_and_evidence: para(6),
    assumptions: [sentence(10), sentence(12), sentence(8)],
    success_criteria: para(2),
    downside_or_regret_check: para(3),
    custom_questions: i % 4 === 0 ? [{ question: "Who else is affected?", answer: para(2) }] : [],
    review_date: reviewDate,
  };
}

function futureDay(days) { return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10); }

async function seedDecisions() {
  const plan = [
    ...Array(40).fill("DRAFT"),
    ...Array(60).fill("LOCKED"),
    ...Array(20).fill("PENDING_REVIEW"),
    ...Array(80).fill("COMPLETED"),
  ];
  const counts = {};
  const t0 = Date.now();
  for (let i = 0; i < plan.length; i++) {
    const target = plan[i];
    const isPrivate = i % 8 === 3; // 25 of 200 = 12.5%
    const [, title] = TOPICS[i % TOPICS.length];
    const { body: d } = await call("POST", "/api/decisions", { title: `${title} #${i}`, description: para(2), is_private: isPrivate });
    const p1 = phase1For(i, futureDay(30 + (i % 300)));
    await call("PUT", `/api/decisions/${d.id}/draft`, { title: d.title, description: d.description, phase1: target === "DRAFT" && i % 3 === 0 ? { ...p1, assumptions: [] } : p1 });
    if (target !== "DRAFT") {
      await call("POST", `/api/decisions/${d.id}/lock`);
      if (target !== "LOCKED") {
        await call("POST", `/api/decisions/${d.id}/start-review`);
        if (target === "COMPLETED") {
          await call("POST", `/api/decisions/${d.id}/complete`, {
            phase2: {
              actual_outcome: para(4),
              assumption_audit: p1.assumptions.map((a, k) => ({ assumption: a, held: (i + k) % 3 !== 0, note: sentence(8) })),
              blind_spots: para(2),
              process_improvements: para(2),
              would_decide_again: i % 5 !== 0,
              would_decide_again_note: sentence(10),
            },
          });
        }
      }
    }
    counts[target] = (counts[target] ?? 0) + 1;
    if (i % 25 === 0) process.stdout.write(`.${i}`);
  }
  console.log(`\ndecisions seeded in ${((Date.now() - t0) / 1000).toFixed(1)} s`, counts);
}

function longMarkdown(kb) {
  const parts = [];
  let size = 0;
  let n = 0;
  while (size < kb * 1024) {
    const block = [
      `## Step ${++n}: ${sentence(4)}`,
      para(4),
      `- **${pick(WORDS)}**: ${sentence(10)}\n- _${pick(WORDS)}_ and \`${pick(WORDS)}\`: ${sentence(9)}\n- [source](https://example.com/${pick(WORDS)}) ${sentence(6)}`,
      "```js\nconst x = compute(" + pick(WORDS) + ");\nconsole.log(x);\n```",
      `1. ${sentence(8)}\n2. ${sentence(7)}\n3. ${sentence(9)}`,
    ].join("\n\n");
    parts.push(block);
    size += block.length;
  }
  return parts.join("\n\n");
}

async function seedChats() {
  const threads = [];
  const messages = [];
  const base = Date.now() - 60 * 86400000;
  for (let t = 0; t < 50; t++) {
    const created = new Date(base + t * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z");
    threads.push({ id: uuid(), title: `Chat ${t}: ${sentence(4)}`, model_tier: pick(["fast", "balanced", "deep"]), use_history: t % 2, created_at: created, updated_at: created });
  }
  // 1,000 messages: 20 per thread, alternating user/model. Every 4th model reply is long (5-20 KB).
  let longCount = 0;
  let bytes = 0;
  for (let t = 0; t < 50; t++) {
    for (let k = 0; k < 20; k++) {
      const role = k % 2 === 0 ? "user" : "model";
      let content;
      if (role === "user") content = para(1 + (k % 3));
      else if (k % 4 === 1) { content = longMarkdown(5 + ((t * 7 + k) % 16)); longCount++; }
      else content = `${para(3)}\n\n- **${pick(WORDS)}** ${sentence(8)}\n- ${sentence(9)}`;
      bytes += content.length;
      messages.push({ id: uuid(), thread_id: threads[t].id, role, content, model: role === "model" ? "gemini-3.8-flash" : null,
        created_at: new Date(Date.parse(threads[t].created_at) + k * 60000).toISOString().replace(/\.\d{3}Z$/, "Z") });
    }
  }
  const head = { format: "decision-log-export", version: 1, exported_at: new Date().toISOString(), decisions: [], settings: [] };
  const r1 = await call("POST", "/api/import", { ...head, chat_threads: threads, chat_messages: messages.slice(0, 500) });
  const r2 = await call("POST", "/api/import", { ...head, chat_threads: threads, chat_messages: messages.slice(500) } /* the app resends all threads with each part (wisdom.js); with [] the server skips every message */);
  console.log("chat import", r1.body.imported, r2.body.imported, `long replies=${longCount}, total content=${(bytes / 1024).toFixed(0)} KB`);
}

const login = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify({ passphrase: PASS }) });
cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
if (!cookie) throw new Error(`login failed ${login.status}`);
if (!process.argv.includes("--chats-only")) await seedDecisions();
if (!process.argv.includes("--decisions-only")) await seedChats();
