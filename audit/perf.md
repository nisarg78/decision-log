# Performance audit: Decision Log v2 (perf-profiler)

**Method.** I followed the `agentic-council:performance-audit` skill's 7 steps: baseline, render bottlenecks, bundle, database queries (EXPLAIN plans), network waterfall, Web Vitals-style lab numbers, and a ranked roadmap. I also used the lens items from the brief. The app was not modified. Everything I wrote is under `audit/perf/` and `/tmp/perf/`. Server: `DEV_PORT=8702 FAKE_PORT=8712 ./scripts/dev-fresh.sh` (the machine rebooted mid-audit, so I restarted it fresh and reseeded).

**What I ran**
- **Seed** (`audit/perf/seed.mjs`), through the real API with the fake Gemini: sign in, then per decision create, PUT draft, lock, start-review and complete. That produced 200 decisions (40 DRAFT, 60 LOCKED, 20 PENDING_REVIEW, 80 COMPLETED). 25 are private (12.5%). The 70 non-private COMPLETED decisions were audited and have wisdom rules, and 140 decisions have embeddings. Chats came through `/api/import`: 50 threads and 1,000 messages, 3.5 MB of content in total, including 250 long Markdown replies of 5–21 KB.
  - The fake Gemini returns sparse vectors (about 1.5 KB of JSON). I replaced them with dense 768-d vectors at Gemini-like precision, about 9.7 KB each (`audit/perf/densify-embeddings.mjs`), so row sizes and parse costs are realistic.
- **Query counts** (`audit/perf/querycount.test.ts`, `npx vitest run audit/perf --silent=false`, passes). The test wraps `env.DB` in a counting proxy: every `first/all/run/raw` counts as 1 query and every `batch()` counts as 1. It also sums `meta.rows_read` and `meta.rows_written` from miniflare D1. It drives `worker.fetch` directly with `createExecutionContext` and `waitOnExecutionContext`, so `waitUntil` work is counted too. Data comes from the seeded export (`audit/perf/fixture-export.json`), loaded through the real import route in 4×50-decision and 2×500-message chunks.
- **EXPLAIN QUERY PLAN** (`audit/perf/explain.py`): all 52 SQL statements in `src/`, run against a copy of the seeded D1 sqlite file.
- **CPU timing** (`audit/perf/cpu-entry.ts` bundled with esbuild, then `audit/perf/cpu.mjs`): run in Node 22 (V8). Each case reports the cold run plus the median and p90 of 21 warm runs, and I repeated the whole script 3 times. `wrangler dev` and workerd freeze timers during CPU work, so the code can't be timed inside the Workers runtime itself.
- **ReDoS** (`audit/perf/redos.mjs`): inputs at n, 2n and 4n characters to expose super-linear growth.
- **Bundle** (`wrangler deploy --dry-run --outdir /tmp/perf/dist`) and gzip -9 sizes of every file in `public/`.
- **Browser** (`audit/perf/browser.py`, `audit/perf/browser2.py`): Python Playwright with Chrome at 390×844, DPR 3, mobile mode. Runs at 1× CPU and with CDP 4× CPU throttling (a phone proxy). Includes a service-worker deploy/rollback test using `context.route` on SW fetches, a "lie-fi" test, a localStorage quota probe and an API waterfall with 150 ms of added RTT. Results are in `/tmp/perf/ui/browser.json` and `/tmp/perf/ui/browser2.json`, with screenshots `/tmp/perf/ui/log-x1.png`, `ask-x1.png`, `log-x4.png` and `ask-x4.png`.

**Couldn't run:** real Cloudflare (no account), so CPU-limit enforcement and real D1 latency are inferred from local measurements. No real iPhone, so 4× CDP throttling stands in. Two other auditors shared the 2 cores, so wall-clock numbers are medians and should be read as noisy. Counts (queries, rows, bytes, DOM nodes) are exact.

## Metrics

| Metric | Value | Budget / limit | Status |
|---|---|---|---|
| Worker bundle (`wrangler deploy --dry-run`) | 82.9 KiB raw / 23.4 KiB gzip | 3 MB (Free) | ok |
| Static first load (index.html, css, 9 JS modules, manifest, icon) | 106.2 KB raw / 35.9 KB gzip, 12 static + 3 API requests | — | ok |
| Largest static file | `js/decision.js` 32.5 KB / 9.3 KB gz (loaded on every screen) | — | P2 |
| Max D1 queries per request | **8**: `POST /api/decisions/:id/complete` (with inline audit) | 50 / invocation (Free) | ok |
| Next highest | login (wrong passphrase) 6; chat send with history 7 (10 statements); import chunk 5–6 batches (up to 552 statements) | 50 | ok |
| N+1 patterns | none: query counts are identical on the empty and the 200-decision DB | — | ok |
| Rows read per request (max) | export 1,307; chat send with history 293; list 203; related 164–165 | 5M/day Free | ok (≈ 0.2% of 5M/day at 50 Log opens) |
| Rows written per request (max) | import 500-message chunk 1,650; 50-decision chunk ≤ 694 | 100k/day Free | ok (full restore ≈ 5.3k rows) |
| Slowest query plan | `findRelated`: `SEARCH decisions USING INDEX idx_decisions_status_review (status=?) ; USE TEMP B-TREE FOR ORDER BY`. It sorts every COMPLETED row in full, about 10 KB of embedding each, before `LIMIT 200`. | — | P2 (PERF-09) |
| CPU: `findRelated` at 200 completed rows | 6.0–6.3 ms warm / 11.0–11.8 ms cold (embedding path); 8.5 ms warm / 10.4–10.6 ms cold (keyword path); plus about 1.5–2.9 ms to materialise 2.9 MB of rows | 10 ms (Free) | **P1** |
| CPU: export JSON (200 decisions, 1,000 messages, 4.6 MB) | build + stringify 6.6–7.9 ms median (cold 8.8–9.8), plus about 5.2 ms to parse the 4.6 MB of D1 results | 10 ms | **P1** |
| CPU: import 50 decisions / 500 messages (1.9 MB body) | 1.4 ms / 1.6 ms median | 10 ms | ok |
| CPU: passphrase check / historyContext / list (200) | 0.06 ms / 1.0–1.1 ms / 1.3–1.5 ms median | 10 ms | ok |
| ReDoS, client `markdown.js` link regex | 50k `[`: 1.0 s; 100k: 4.1 s; 200k: 18.1 s (×4.4 per doubling, quadratic) | — | P2 |
| ReDoS, server `gemini.ts:161` | 8k newlines inside Gemini JSON: 31 ms; 16k: 120 ms; 32k: 477 ms CPU | 10 ms | **P1** |
| `GET /api/decisions` payload | 726 KB JSON / 119.5 KB gzip on the wire; the Log screen needs about 73 KB | — | **P1** |
| Log time to first meaningful render | median 297 ms (1×) / 506 ms (4× CPU); FCP 64 / 116 ms; local RTT ≈ 0 | — | ok locally, see PERF-05 |
| DOM nodes: Log (200 entries) / Ask (91.5 KB thread) / Wisdom | 1,688 / 1,415 / 276 | < 1,500 suggested | ok |
| Long tasks while scrolling Log, Wisdom, Ask (1× and 4×) | 0 | 0 | ok |
| Long task when opening the 91.5 KB Ask thread | none at 1×; **194 ms** at 4× | < 50 ms | P2 |
| JS heap: Log / Ask | 20.2 MB / 7.7 MB | — | ok |
| localStorage after 10 opened decisions | 777k chars (`dl:list` 726k plus `d:<id>` copies 50k) | about 5.2M chars (Chrome) | P2 |
| Service worker cache | 13 shell files, 107 KB; **0 `/api` entries**; largest entry 32 KB | — | ok |

## Findings (most severe first)

### PERF-01 · P1 · `findRelated` is close to or over the Workers Free 10 ms CPU limit at its 200-row cap
- **file:line** `src/coach.ts:310` (`SELECT * … LIMIT 200`), `src/coach.ts:331-333` (`toDecision` plus `JSON.parse(row.embedding)` for every row)
- **repro_steps** Run `npx esbuild audit/perf/cpu-entry.ts --bundle --platform=node --format=esm --outfile=/tmp/perf/cpu-bundle.mjs`, then `node audit/perf/cpu.mjs /tmp/perf/explain-copy.sqlite audit/perf/fixture-export.json`, 3 runs. The rows are 200 COMPLETED decisions with dense 768-d embeddings (cloned from the seeded rows).
- **evidence**
  - Embedding path: median 6.32 / 6.04 ms, cold 11.01 / 11.81 ms.
  - Keyword path (private decisions, or no embeddings): median 8.54 / 8.48 ms, cold 10.60 / 10.41 ms.
  - Breakdown: `JSON.parse` of the 200 embeddings is 5.5–5.7 ms, `keywordSimilarity` ×200 is 2.3–2.4 ms, cosine ×200 is 0.11 ms.
  - The `SELECT *` result is 2.9 MB of JSON per call, and materialising it costs another 1.5–2.9 ms by a `JSON.parse` proxy.
  - Measured route: 4 queries, 164 rows read (`/tmp/perf/qc.json`).
  - The seeded DB has 80 COMPLETED decisions (about 40% of this cost). Cost grows linearly up to the cap.
- **suggested_fix**
  - Select only the columns the result uses: `id, title, embedding, embedding_model, wisdom_rule, json_extract(phase_1_json,'$.chosen_option'), json_extract(phase_1_json,'$.decision_statement'), json_extract(phase_2_json,'$.would_decide_again'), json_extract(phase_2_json,'$.process_improvements')`.
  - Score first, then build lessons only for the top 3.
  - Store embeddings as a Float32 BLOB: 3 KB instead of about 9.7 KB, and `new Float32Array(buf)` replaces `JSON.parse`. That removes about 90% of the CPU.
  - Add `INDEX (status, completed_at)` (PERF-09).
- **Expected:** under 2 ms at 200 rows.

### PERF-02 · P1 · One-shot export exceeds the 10 ms CPU limit at realistic data size and grows linearly
- **file:line** `src/export.ts:64-86` (`buildExport` reads all four tables in one batch), `src/export.ts:408-422`
- **repro_steps**
  1. Seed with `node audit/perf/seed.mjs http://127.0.0.1:8702`, then run `curl -b <cookie> 'http://127.0.0.1:8702/api/export?format=json'` (4,576,995 bytes) and `node audit/perf/cpu.mjs …`.
  2. Time `JSON.parse` of `/tmp/perf/export.json`.
- **evidence**
  - `buildExport + JSON.stringify` (200 decisions, 1,000 messages): median 7.93 / 6.63 ms, cold 9.75 / 8.84 ms.
  - Markdown export: median 3.87 / 3.68 ms.
  - Parsing the 4.6 MB result set (a proxy for D1 result materialisation): 5.16 ms median.
  - Together that is about 12–15 ms of CPU for one request, against a 10 ms limit.
  - Only 2 queries and 1,307 rows read, so this is a CPU problem, not a query problem.
  - Chat content is 3.5 MB of the 4.6 MB.
- **suggested_fix** Paginate the export the same way import is chunked, e.g. `GET /api/export?part=decisions&after=<created_at>&limit=50` and `part=messages&limit=300`. The app assembles the file and Markdown from the parts, so each invocation stays at about 2 ms. Alternatively, make chat history an opt-in part of the export.

### PERF-03 · P1 · Quadratic regex on Gemini output (`parseJsonText`) can burn hundreds of ms of Worker CPU
- **file:line** `src/gemini.ts:161` (`.replace(/\s*```$/, "")`)
- **repro_steps** Run `node audit/perf/redos.mjs` and `node audit/perf/stream-worst.mjs`. The input is Gemini-style JSON with a run of newlines inside it: `'{"title":"x",' + "\n".repeat(n) + '"a":1}'`.
- **evidence**
  - 2k newlines: 2.1 ms. 8k: 30.9 ms. 16k: 120.5 ms. 32k: 477 ms. Growth is ×4 per doubling (`/tmp/perf/redos.txt`, `/tmp/perf/stream-worst.txt`).
  - Runaway whitespace until the max-token cutoff is a known Gemini JSON-mode failure. When it happens, the invocation goes over the 10 ms limit instead of returning a clean 502 `ai_error`.
  - On `/complete` the audit runs inline after `completeDecision` has already committed (`src/decisions.ts:251-255`). If the limit kills the invocation there, the phone gets an error for a review that was actually saved. This consequence comes from the code path; I couldn't reproduce it on Cloudflare.
- **suggested_fix** Strip the fence without backtracking: `let s = text.trim(); if (s.startsWith("```")) s = s.replace(/^```(?:json)?/, "").trimStart(); if (s.endsWith("```")) s = s.slice(0, -3).trimEnd();`. Verified: 32k newlines takes 0.0 ms and fenced input still parses. Optionally reject Gemini text over about 64 KB before parsing.

### PERF-04 · P1 · `GET /api/decisions` returns about 10× the data the Log needs, and the phone rewrites it into localStorage
- **file:line** `src/db.ts:94-99` (`SELECT *`), `src/decisions.ts:160-170`, `public/js/log.js:67-68`, `public/js/store.js:36-42` (`saveDecision` re-parses and rewrites the whole list)
- **repro_steps** `curl -b <cookie> -H 'Accept-Encoding: gzip' http://127.0.0.1:8702/api/decisions`, then compare with a slim projection (`/tmp/perf/list.json`). In the browser, `audit/perf/browser.py` measures the `saveDecision`-equivalent parse and write of `dl:list`.
- **evidence**
  - 200 items: 743,224 bytes of JSON (119,530 B gzip on the wire). Breakdown: phase1 411 KB, phase2 134 KB, audit 41 KB.
  - The ten fields Log uses, plus `quadrant` and progress, are 72,905 bytes.
  - `SELECT *` also pulls 140 embeddings (about 1.35 MB) from D1 into the Worker on every Log open, and `toDecision` parses 5 JSON columns per row: 1.3–1.5 ms of CPU at 200 rows, linear in size.
  - The phone stores 726k chars in `dl:list` on every Log visit.
  - Every draft autosave (700 ms debounce, `public/js/decision.js:151,163`) calls `store.saveDecision`, which parses and rewrites the list: 4.2 ms at 1× and 15.2 ms at 4× CPU per call.
- **suggested_fix**
  - Add a summary query for the list: `SELECT id,title,status,is_private,impact_type,locked_at,review_date,completed_at,updated_at,wisdom_rule, json_extract(ai_audit_json,'$.quadrant') AS quadrant, phase_1_json FROM decisions …`. Drop `phase_1_json` too if you compute `lock_progress` server-side.
  - Keep full decisions only under `d:<id>`.
  - In `saveDecision`, update the summary entry in place.
- **Expected:** list about 73 KB raw / about 12 KB gzip; localStorage write under 1 ms.

### PERF-05 · P1 · App open runs three serial API round trips before the list request starts
- **file:line** `public/js/main.js:157-161` (`await` session, then `await refreshSettings()`, then `await syncDrafts()`, then route), then `public/js/log.js:67`
- **repro_steps** `python3 -I audit/perf/browser2.py http://127.0.0.1:8702` adds 150 ms to every `/api` response (a typical phone to edge to D1 round trip) and reads Resource Timing.
- **evidence** Run 1: `/api/auth/session` 167→344 ms, then `/api/settings` 346→511 ms, then `/api/decisions` 514→705 ms. Runs 2 and 3 show the same strictly serial chain (`/tmp/perf/ui/browser2.json`). The list can't start until two full RTTs have passed. Locally (RTT ≈ 0) the Log first meaningful render is 297 ms median at 1× and 506 ms at 4× CPU.
- **suggested_fix**
  - Drop the `/api/auth/session` pre-check: `/api/decisions` already answers 401 `signed_out`, which `api.js` turns into the sign-in screen.
  - Start `refreshSettings()` and the list fetch in parallel, and don't block the first paint on `syncDrafts()`.
- **Expected:** saves 2 RTTs, about 300 ms at 150 ms RTT, on every cold open.

### PERF-06 · P1 · Network-first service worker has no timeout, so the app stays blank on a hanging network even though the shell is cached
- **file:line** `public/sw.js:31-39` (`fetch(req)`, falls back to cache only on rejection)
- **repro_steps** `audit/perf/browser2.py`, "lie-fi" section: sign in, reload so the SW controls the page and Cache Storage holds the 13 shell files, then make every request hang via `ctx.route('**/*', no response)` and reload.
- **evidence** `{"rendered": false, "gave_up_after_ms": 20002, "error": "Page.goto: Timeout 20000ms exceeded."}`. Nothing rendered in 20 s. In the same session, true offline (`set_offline(True)`) rendered the cached app with its offline banner at once (`sw_update.offline_app_rendered: true`, `/tmp/perf/ui/browser.json`). On a weak cellular signal the home-screen app shows a white screen until the OS gives up on TCP.
- **suggested_fix** Race the network against a timeout for navigations and shell files, e.g. `Promise.race([fetch(req), timeout(3000)])`, then fall back to `caches.match(key)` and keep updating the cache in the background. Or serve shell files stale-while-revalidate and bump `CACHE` per release.

### PERF-07 · P2 · `markdown.js` link regex is quadratic on `[` runs and on unclosed URLs
- **file:line** `public/js/markdown.js:13`
- **repro_steps** `node audit/perf/redos.mjs`; `node audit/perf/stream-worst.mjs`
- **evidence**
  - 50k `[`: 1,010 ms. 100k: 4,105 ms. 200k: 18,120 ms (×4.41 per doubling).
  - `[a` repeated: 517 / 2,317 / 8,244 ms.
  - `[a](http://x` repeated: 110 / 453 / 1,755 ms.
  - A 20 KB reply made of `See [`: 32 ms per render. While it streams, `ask.js:142` re-renders the whole text every frame, which adds up to 1,417 ms of main-thread time on desktop at 1×.
  - All the other inputs (`*`, `_`, backticks, `**a`, nested lists, long lines, `#`, unclosed fences) are linear.
  - The input is Gemini text only (user bubbles are escaped, not rendered), so this needs a pathological reply.
- **suggested_fix** Use `/\[([^\[\]\n]+)\]\((https?:\/\/[^\s()\[\]]+)\)/g`. Verified: 200k `[` takes 0.3 ms, `[a](http://x`×n takes 0.3 ms, and normal links render the same. Also cap the incremental re-render, e.g. render the finished paragraphs once and only re-render the tail.

### PERF-08 · P2 · Opening a long Ask thread renders every message at once, with a 194 ms long task at 4× CPU
- **file:line** `src/chat.ts:97-104` (no LIMIT), `public/js/ask.js:46` (`messages.map(bubble)`)
- **repro_steps** `audit/perf/browser.py` opens the seeded thread with the most content (91,510 B, 20 messages).
- **evidence**
  - At 1×: 99 ms wall, no long task, 1,415 DOM nodes.
  - At 4× CPU: 351 ms wall, one long task of 194 ms, layout 190 ms, style recalculation 57 ms.
  - Scrolling the thread afterwards: 0 long tasks.
  - Cost grows linearly with thread length because there's no LIMIT or pagination.
- **suggested_fix** Return the latest 30 messages with a "load earlier" cursor (`WHERE thread_id=? AND (created_at,rowid) < (?,?) ORDER BY … DESC LIMIT 30`). Optionally add `content-visibility: auto` on `.msg` so off-screen bubbles skip layout.

### PERF-09 · P2 · `ORDER BY completed_at` sorts every COMPLETED row in a temp B-tree, so `LIMIT 200` can't stop early
- **file:line** `src/coach.ts:310`, `src/db.ts:226-231`, `src/chat.ts:54-57`, `migrations/0001_init.sql:36-38`
- **repro_steps** `python3 -I audit/perf/explain.py /tmp/dl-state-8702/v3/d1/miniflare-D1DatabaseObject/*.sqlite`
- **evidence**
  - All three queries plan as `SEARCH decisions USING INDEX idx_decisions_status_review (status=?) ; USE TEMP B-TREE FOR ORDER BY`. For `findRelated` the sort holds full rows, about 15 KB each including the embedding.
  - Rows read equals the total COMPLETED count (164 for related at 80 completed, because two statements share the request).
  - With `CREATE INDEX idx_dec_status_completed ON decisions (status, completed_at)` the plan becomes `SEARCH decisions USING INDEX idx_dec_status_completed (status=?)`, with no temp B-tree. Same fix for `listDecisions(status)` with `(status, updated_at)`.
- **suggested_fix** Add migration `0002`: `CREATE INDEX idx_decisions_status_completed ON decisions (status, completed_at); CREATE INDEX idx_decisions_status_updated ON decisions (status, updated_at);`.

### PERF-10 · P2 · Chat "Use my decisions" loads 100 full rows (embeddings included) to keyword-rank them on two fields
- **file:line** `src/chat.ts:58`
- **repro_steps** `npx vitest run audit/perf --silent=false`, route `POST /chat/threads/:id/messages (use_history)`.
- **evidence** 7 queries (10 statements), 293 rows read, against 26 rows read without history. `SELECT *` brings up to 100 × (about 3.6 KB JSON + 9.7 KB embedding), about 1.3 MB, into the Worker. The scoring itself is about 1.0–1.1 ms.
- **suggested_fix** Select `id, title, status, phase_1_json, json_extract(phase_2_json,'$.actual_outcome'), json_extract(phase_2_json,'$.would_decide_again')` and leave out `embedding`, `ai_audit_json`, `triage_json` and `challenge_json`.

### PERF-11 · P2 · localStorage grows about 3.6k chars per decision, plus per-decision copies, and quota errors are swallowed
- **file:line** `public/js/store.js:16-23` (`write` returns false on QuotaExceededError), `public/js/store.js:38-44`, `public/js/log.js:68` (return value ignored)
- **repro_steps** `audit/perf/browser.py` (localStorage section) and `audit/perf/browser2.py` (`ls_quota`).
- **evidence**
  - After opening 10 decisions: 13 keys, 776,955 chars. `dl:list` is 726,193 chars (3,631 per decision) and the `d:<id>` copies are 49,955.
  - Chrome's quota is about 5.24M chars (4.51M free plus 0.73M used). `dl:list` alone runs out of room at about 1,440 decisions, sooner as `d:<id>` copies pile up (they're never pruned).
  - When writes fail, the offline copy goes stale silently.
  - PERF-04's slim list reduces this about 10×.
- **suggested_fix** Store the slim list (PERF-04). Keep at most N `d:<id>` copies, LRU or only drafts and pending reviews. Surface write failures, for example with a one-time toast.

### PERF-12 · P2 · `promoteDue` UPDATE runs on every read (list, get, start-review, complete)
- **file:line** `src/decisions.ts:161,182,226,244`; `src/db.ts:103-111`
- **repro_steps** Query-count test: `GET /api/decisions` runs 3 queries (session, `UPDATE … PENDING_REVIEW`, `SELECT *`), and `GET /api/decisions/:id` runs the same 3.
- **evidence** The UPDATE is cheap (`SEARCH … USING COVERING INDEX idx_decisions_status_review`, 0 rows written when nothing is due). But it adds a write and an extra round trip to every read path, and it would pin reads to the primary if D1 read replication or the Sessions API is ever enabled.
- **suggested_fix** Run `promoteDue` once per day: a Cron Trigger (free), or a guard on a `settings.last_promote_day` value. Or derive "due" at read time (`status='LOCKED' AND review_date <= ?`) without writing.

### PERF-13 · P2 · A single chat reply over 24,000 chars wipes all chat history from the next request
- **file:line** `src/chat.ts:147-153` (`if (budget - m.content.length < 0) break;`)
- **repro_steps** Run the exact copy of the loop in Node: `node -e '…'` with the newest message at 25,000 chars, then a short user turn and a short model turn.
- **evidence**
  - Output: `prior turns sent: 0`.
  - On the seeded threads (5–21 KB replies) 6–10 of the 20 fetched turns fit, median 17.9k chars, so the budget works in normal cases.
  - Gemini replies have no length cap, though, and a follow-up such as "what about point 3?" then reaches Gemini with no context.
- **suggested_fix** Truncate an oversize message, e.g. keep its first 4k and last 4k chars, instead of `break`. Or always include the newest model turn, trimmed.

### PERF-14 · P2 · All 8 modules load eagerly through a 3-level import chain, with no `modulepreload`
- **file:line** `public/js/main.js:2-8`, `public/index.html:24`
- **repro_steps** `audit/perf/browser.py`: 15 requests per Log load. gzip sizes from the bundle step.
- **evidence**
  - Every load fetches index.html, then main.js, then 7 modules, then markdown.js (via ask.js): 3 sequential RTT levels, 35.9 KB gzip in total.
  - `decision.js` (32.5 KB raw, 9.3 KB gz, 26% of the JS) and `ask.js` / `markdown.js` aren't needed for the Log screen.
  - `max-age=0, must-revalidate` means each launch revalidates all 12 static files.
- **suggested_fix** Add `<link rel="modulepreload">` for the 8 modules in `index.html` (one RTT level instead of 3). Load `decision.js`, `ask.js` and `wisdom.js` with `import()` from the router.

### PERF-15 · P2 · `/api/import` ignores messages whose thread exists only in the database (doesn't match the code comment)
- **file:line** `src/export.ts:336-339` (only threads present in the file are looked up), `src/export.ts:362`
- **repro_steps**
  1. Import 50 threads plus 500 messages.
  2. POST `/api/import` with `chat_threads: []` and the next 500 messages for those threads.
- **evidence**
  - The first run of `audit/perf/seed.mjs` printed `{ chat_threads: 0, chat_messages: 0 }` for part 2. The server skipped all 500 messages as "invalid or its chat is missing", and `SELECT COUNT(*) FROM chat_messages` returned 500 instead of 1,000.
  - The app is not affected: `public/js/wisdom.js:221-222` resends every thread with each message part.
  - That workaround makes each 500-message part carry all threads again and re-run the thread lookup.
  - The comment at `export.ts:334` says "whose thread exists in the file or the database".
- **suggested_fix** Also look up the distinct `thread_id`s of the messages: `existingIds(db, "chat_threads", [...new Set(messages.map(m => m.thread_id))])`. The app can then stop resending threads.

## Optimization roadmap (impact ÷ effort)

| Priority | Change | Expected impact | Effort |
|---|---|---|---|
| Now | PERF-03 fence strip without regex | Removes a possible ≥100 ms CPU spike on degenerate Gemini output | 2 lines |
| Now | PERF-07 link regex | Removes quadratic UI freezes | 1 line |
| Now | PERF-05 parallelise or drop pre-checks | −2 RTT on every app open (about 300 ms on cellular) | ~10 lines |
| Next | PERF-04 slim list and localStorage | List 726 KB to 73 KB (gzip 120 KB to about 12 KB); autosave 15 ms to under 1 ms at 4× | Small: new SELECT + client mapping |
| Next | PERF-01 column-pruned `findRelated` (+ Float32 BLOB later) | 6–12 ms to under 2 ms CPU at 200 rows | Small; BLOB needs a migration |
| Next | PERF-02 chunked export | Keeps export under 10 ms CPU at any size | Medium (mirror the import chunking) |
| Next | PERF-06 SW timeout fallback | App opens from cache in about 3 s on lie-fi instead of hanging | ~10 lines |
| Later | PERF-09 indexes, PERF-10 pruned history query, PERF-08 message pagination, PERF-11 to PERF-15 | Scale headroom | Small each |

## Passed checks (held up)
- **No N+1 anywhere.** Every route runs a fixed number of queries, identical on the empty and the 200-decision DB (list 3 → 3, wisdom 2 → 2). Max 8 queries per invocation (`complete`), far below D1 Free's 50. Import batches statements (up to 296 per decision chunk, 552 per message chunk) into 4–5 `batch()` calls. Per the [D1 limits docs](https://developers.cloudflare.com/d1/platform/limits/index.md), a batch counts as one query.
- **Indexes on hot paths.** Every point lookup uses a PK or autoindex: sessions on every request, decisions by id, threads by id. Chat history and thread messages use `idx_chat_messages_thread`. `promoteDue` uses a covering index. Session purge uses `idx_sessions_expires`. There are no unintended full-table SCANs. The only SCANs are the export, the index-ordered full list and `LIMIT` queries, and the 3-row settings table.
- **D1 free quotas.** Max rows read per request is 1,307 (export), and a Log open reads 203. At 50 Log opens a day that's about 10k rows, about 0.2% of the 5M/day free read allowance ([D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/index.md)). A full 200-decision plus 1,000-message restore writes about 5.3k rows, about 5% of 100k/day.
- **Cheap CPU paths.**
  - Passphrase check (2× SHA-256 + timingSafeEqual): 0.06 ms warm, 1.4–1.6 ms cold.
  - Import of a 50-decision chunk: 1.4 ms. A 500-message, 1.9 MB chunk: 1.6 ms.
  - `historyContext`: 1.0–1.1 ms. Cosine ×200: 0.11 ms.
- **Server regexes on user input are linear:** `keywords` split, chat title `\s+`, `guard`'s SQLITE_CONSTRAINT strip and the router patterns. So are the SSE regexes in `ask.js`.
- **Scrolling.** 0 long tasks while scrolling Log (21,211 px, 200 entries), Wisdom and a 70,208 px Ask thread, at both 1× and 4× CPU. DOM sizes are moderate (1,688 / 1,415 / 276 nodes).
- **Service worker** (`/tmp/perf/ui/browser.json` → `sw_update`):
  - Caches only the 13 shell files (107 KB, largest 32 KB) and never `/api` (0 entries after a full session, including export and API traffic).
  - Network-first picks up a simulated deploy at once (`after_deploy_online_cache_has_marker: true`) and serves it offline (`offline_app_rendered: true`).
  - A rollback is picked up on the next online load (`after_rollback_online_cache_has_marker: false`), so no stale app is served while online.
  - `/sw.js` is served `no-cache`.
- **Compression and caching.** Static files and API JSON are gzip-encoded in `wrangler dev` (list 119.5 KB on the wire for 726 KB). Static assets carry an ETag and `max-age=0, must-revalidate`.
- **Bundle.** The Worker is 82.9 KiB / 23.4 KiB gzip with no third-party runtime code. The client has no dependencies: 35.9 KB gzip first load in total.

## Not confirmed
- Whether Cloudflare's Free plan kills the PERF-01, PERF-02 and PERF-03 invocations at exactly 10 ms. There was no account, and edge CPU speed may differ from this machine's. The numbers above are V8 timings of the same code on a shared desktop core, plus a JSON-parse proxy for D1 result materialisation.
- How long a real iPhone takes to give up in the lie-fi case (PERF-06). The test only proves nothing renders within 20 s.
- The iOS Safari localStorage quota (PERF-11). Only Chrome's quota (about 5.24M chars) was measured.

## Appendix A: D1 queries per request (measured, `audit/perf/querycount.test.ts`)

Chat send counts include the streamed reply's save, which completes before the SSE body ends. Lock shows its `waitUntil` embedding write separately.

| Route (seeded DB unless noted) | D1 queries (batch=1) | statements | rows read | rows written |
|---|---:|---:|---:|---:|
| POST /api/auth/login (wrong) | 6 | 6 | 0 | 4 |
| POST /api/auth/login (ok) | 3 | 5 | 4 | 4 |
| GET /api/auth/session | 1 | 1 | 1 | 0 |
| GET /api/health | 1 | 1 | 0 | 0 |
| GET /api/decisions [empty DB] | 3 | 3 | 4 | 0 |
| GET /api/wisdom [empty DB] | 2 | 2 | 2 | 0 |
| POST /api/import (50 decisions, chunk 1) | 5 | 112 | 231 | 370 |
| POST /api/import (50 decisions, chunk 2) | 5 | 152 | 351 | 450 |
| POST /api/import (50 decisions, chunk 3) | 5 | 258 | 643 | 636 |
| POST /api/import (50 decisions, chunk 4) | 5 | 296 | 739 | 694 |
| POST /api/import (50 threads + 500 messages, chunk 1) | 6 | 552 | 101 | 1650 |
| POST /api/import (50 threads + 500 messages, chunk 2) | 5 | 502 | 101 | 1500 |
| GET /api/decisions (200 rows) | 3 | 3 | 203 | 0 |
| GET /api/decisions?status=completed | 3 | 3 | 164 | 0 |
| GET /api/wisdom (seeded) | 2 | 2 | 152 | 0 |
| POST /api/decisions (create) | 3 | 3 | 3 | 5 |
| GET /api/decisions/:id | 3 | 3 | 4 | 0 |
| PUT /api/decisions/:id/draft | 4 | 4 | 5 | 2 |
| POST /:id/structure (AI) | 3 | 3 | 3 | 0 |
| POST /:id/triage (AI) | 5 | 5 | 7 | 2 |
| POST /:id/challenge (AI) | 5 | 5 | 6 | 2 |
| GET /:id/related (200 completed scanned, embeddings) | 4 | 4 | 164 | 0 |
| PUT /:id/privacy | 4 | 4 | 5 | 2 |
| POST /:id/lock (+embed in waitUntil) | 5 | 5 | 6 | 3 |
| POST /:id/lock (+embed in waitUntil) (waitUntil) | 1 | 1 | 3 | 1 |
| POST /:id/start-review | 5 | 5 | 8 | 3 |
| POST /:id/complete (+audit inline) | 8 | 8 | 12 | 5 |
| POST /:id/audit (AI re-run) | 5 | 5 | 6 | 2 |
| POST /api/decisions (private) | 3 | 3 | 3 | 5 |
| GET /:id/related (private: keyword over 200) | 3 | 3 | 165 | 0 |
| DELETE /api/decisions/:id (draft) | 3 | 3 | 4 | 1 |
| GET /api/chat/threads | 2 | 2 | 51 | 0 |
| GET /api/chat/threads/:id (20 msgs) | 3 | 3 | 23 | 0 |
| PUT /api/chat/threads/:id | 4 | 4 | 5 | 2 |
| POST /chat/threads/:id/messages (no history) | 6 | 8 | 26 | 10 |
| POST /chat/threads/:id/messages (use_history) | 7 | 10 | 293 | 10 |
| POST /api/chat/threads | 4 | 4 | 4 | 3 |
| DELETE /api/chat/threads/:id | 3 | 3 | 3 | 1 |
| GET /api/export?format=json | 2 | 5 | 1307 | 0 |
| GET /api/export?format=md | 2 | 5 | 1307 | 0 |
| GET /api/settings | 2 | 2 | 2 | 0 |
| PUT /api/settings (all 3 keys) | 5 | 5 | 4 | 6 |
| POST /api/settings/check-gemini | 2 | 2 | 4 | 0 |
| GET /api/nope (404) | 1 | 1 | 1 | 0 |
| POST /api/auth/logout | 1 | 1 | 1 | 1 |

## Appendix B: EXPLAIN QUERY PLAN for every SQL statement in `src/` (seeded DB)

| Statement (file:line) | EXPLAIN QUERY PLAN | Verdict |
|---|---|---|
| router.ts:30 health | `SCAN CONSTANT ROW` | ok |
| auth.ts:61 readBucket | `SEARCH login_attempts USING INDEX sqlite_autoindex_login_attempts_1 (bucket=?)` | ok |
| auth.ts:83 recordFailure upsert | `(insert, no read plan)` | ok |
| auth.ts:121 sliding cooldown | `SEARCH login_attempts USING INDEX sqlite_autoindex_login_attempts_1 (bucket=?)` | ok |
| auth.ts:136 delete attempts | `SEARCH login_attempts USING INDEX sqlite_autoindex_login_attempts_1 (bucket=?)` | ok |
| auth.ts:137 purge expired sessions | `SEARCH sessions USING INDEX idx_sessions_expires (expires_at<?)` | ok |
| auth.ts:138 insert session | `(insert, no read plan)` | ok |
| auth.ts:153 session lookup (EVERY request) | `SEARCH sessions USING INDEX sqlite_autoindex_sessions_1 (token_hash=?)` | ok |
| auth.ts:159 session extend | `SEARCH sessions USING INDEX sqlite_autoindex_sessions_1 (token_hash=?)` | ok |
| auth.ts:172 logout | `SEARCH sessions USING INDEX sqlite_autoindex_sessions_1 (token_hash=?)` | ok |
| db.ts:83 getRow | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:94 listDecisions(status) | `SEARCH decisions USING INDEX idx_decisions_status_review (status=?) ; USE TEMP B-TREE FOR ORDER BY` | temp sort, tiny set: ok |
| db.ts:95 listDecisions(all) | `SCAN decisions USING INDEX idx_decisions_updated` | index-ordered scan (intended: full list / export / LIMIT) |
| db.ts:103 promoteDue (list/get/start-review/complete) | `SEARCH decisions USING COVERING INDEX idx_decisions_status_review (status=? AND review_date>? AND review_date<?)` | ok |
| db.ts:120 insertDraft | `(insert, no read plan)` | ok |
| db.ts:131 updateDraft | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:139 setPrivacy | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:149 lockDecision | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:160 startReview | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:168 completeDecision | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:176 deleteDraft | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:182 setTriage | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:190 setChallenge | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:197 setAudit | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:208 setEmbedding | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| db.ts:227 listWisdom | `SEARCH decisions USING INDEX idx_decisions_status_review (status=?) ; USE TEMP B-TREE FOR ORDER BY` | sort in temp B-tree (see PERF-09) |
| coach.ts:299 findRelated | `SEARCH decisions USING INDEX idx_decisions_status_review (status=?) ; USE TEMP B-TREE FOR ORDER BY` | sort in temp B-tree (see PERF-09) |
| chat.ts:41 requireThread | `SEARCH chat_threads USING INDEX sqlite_autoindex_chat_threads_1 (id=?)` | ok |
| chat.ts:55 historyContext rules | `SEARCH decisions USING INDEX idx_decisions_status_review (status=?) ; USE TEMP B-TREE FOR ORDER BY` | sort in temp B-tree (see PERF-09) |
| chat.ts:60 historyContext decisions | `SCAN decisions USING INDEX idx_decisions_updated` | index-ordered scan (intended: full list / export / LIMIT) |
| chat.ts:83 listThreads | `SCAN chat_threads USING INDEX idx_chat_threads_updated` | index-ordered scan (intended: full list / export / LIMIT) |
| chat.ts:93 createThread | `(insert, no read plan)` | ok |
| chat.ts:103 getThread messages | `SEARCH chat_messages USING INDEX idx_chat_messages_thread (thread_id=?)` | ok |
| chat.ts:115 updateThread | `SEARCH chat_threads USING INDEX sqlite_autoindex_chat_threads_1 (id=?)` | ok |
| chat.ts:123 deleteThread (cascade) | `SEARCH chat_threads USING INDEX sqlite_autoindex_chat_threads_1 (id=?)` | ok |
| chat.ts:  cascade target (FK child lookup) | `SEARCH chat_messages USING INDEX idx_chat_messages_thread (thread_id=?)` | ok |
| chat.ts:145 chat history (send) | `SEARCH chat_messages USING INDEX idx_chat_messages_thread (thread_id=?)` | ok |
| chat.ts:166 insert user msg | `(insert, no read plan)` | ok |
| chat.ts:171 thread touch | `SEARCH chat_threads USING INDEX sqlite_autoindex_chat_threads_1 (id=?)` | ok |
| chat.ts:206 insert model msg | `(insert, no read plan)` | ok |
| export.ts:71 export decisions | `SCAN decisions USING INDEX idx_decisions_created` | index-ordered scan (intended: full list / export / LIMIT) |
| export.ts:72 export threads | `SCAN chat_threads ; USE TEMP B-TREE FOR ORDER BY` | full scan (intended: tiny table / export) |
| export.ts:73 export messages | `SCAN chat_messages USING INDEX idx_chat_messages_thread` | index-ordered scan (intended: full list / export / LIMIT) |
| export.ts:74 export settings | `SCAN settings USING INDEX sqlite_autoindex_settings_1` | index-ordered scan (intended: full list / export / LIMIT) |
| export.ts:228 import insert decision | `(insert, no read plan)` | ok |
| export.ts:252 import walk LOCKED | `SEARCH decisions USING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| export.ts:306 existingIds | `SEARCH decisions USING COVERING INDEX sqlite_autoindex_decisions_1 (id=?)` | ok |
| export.ts:338 import thread | `(insert, no read plan)` | ok |
| export.ts:357 import message | `(insert, no read plan)` | ok |
| export.ts:369 import setting | `(insert, no read plan)` | ok |
| settings.ts:37 loadSettings (every AI call) | `SCAN settings` | full scan (intended: tiny table / export) |
| settings.ts:62 save setting | `(insert, no read plan)` | ok |

## Appendix C: CPU timings (Node 22 / V8, ms; cold, then median and p90 of 21 runs; 3 repeats in `/tmp/perf/cpu-run{1,2,3}.txt`)

| Case | cold | median | p90 |
|---|---:|---:|---:|
| passphraseMatches (2x SHA-256 + timingSafeEqual) | 1.37 | 0.06 | 0.14 |
| findRelated compute: 200 rows toDecision + JSON.parse(768-d) + cosine | 11.81 | 6.04 | 7.54 |
| findRelated compute: 200 rows keyword path (private / no embeddings) | 10.41 | 8.48 | 9.04 |
| - JSON.parse 200 embeddings only | 5.39 | 5.7 | 6.58 |
| - cosine x200 only (pre-parsed) | 0.37 | 0.11 | 0.17 |
| - keywordSimilarity x200 only | 2.6 | 2.26 | 2.86 |
| - D1 result materialisation proxy: JSON.parse(200 full rows) | 2.96 | 1.63 | 2.87 |
| historyContext (30 rules + 100 decisions keyword ranked) | 2.05 | 1.09 | 1.69 |
| export JSON: buildExport + JSON.stringify (200 dec, 1000 msgs) | 8.84 | 6.63 | 7.93 |
| export MD: buildExport + toMarkdown | 6.99 | 3.68 | 6.14 |
| - toMarkdown only (chat filter is O(threads x messages)) | 3.62 | 2.97 | 3.86 |
| import 50-decision chunk: JSON.parse body + importData | 2.61 | 1.36 | 1.97 |
| import 500-message chunk (1.8 MB): JSON.parse body + importData | 2.04 | 1.56 | 2.01 |
| list endpoint: 200 rows toDecision + JSON.stringify | 1.78 | 1.33 | 1.44 |
| JSON.parse of the 4.6 MB export (D1 materialisation proxy) | — | 5.16 | — |
| JSON.stringify of the export object | — | 6.51 | — |

## Appendix D: ReDoS timings (`audit/perf/redos.mjs`, ms at 50k / 100k / 200k chars; ratio = 200k ÷ 100k)

| Input | 50k | 100k | 200k | ratio | super-linear |
|---|---:|---:|---:|---:|---|
| 50k '*' | 0.21 | 0.49 | 0.95 | 1.93 | no |
| 50k '_' | 0.21 | 0.4 | 0.92 | 2.31 | no |
| 50k '[' | 1010.77 | 4104.54 | 18120.4 | 4.41 | **yes** |
| 50k '`' | 0.02 | 0.04 | 0.15 | 3.58 | no |
| '[a](' repeated | 0.18 | 0.38 | 0.93 | 2.46 | no |
| '**a' repeated | 0.77 | 2.13 | 4.22 | 1.98 | no |
| '*a' repeated | 0.17 | 0.32 | 0.79 | 2.45 | no |
| '_a' repeated | 0.19 | 0.38 | 0.84 | 2.23 | no |
| '__a' repeated | 0.88 | 1.65 | 3.4 | 2.06 | no |
| '[a' repeated (no ]) | 517.4 | 2316.73 | 8243.94 | 3.56 | **yes** |
| '[a]' + '(http://x' repeated | 110.27 | 452.79 | 1754.59 | 3.88 | **yes** |
| '`a' repeated | 6.29 | 10.92 | 30.18 | 2.76 | no |
| 'a ' * n (one long line) | 0.13 | 0.27 | 0.7 | 2.57 | no |
| deeply nested list (n/8 lines) | 9.69 | 18.74 | 41.96 | 2.24 | no |
| n/2 list items '- *x' | 10.68 | 22.29 | 44.36 | 1.99 | no |
| continuation lines in one list item | 1.24 | 1.65 | 3.66 | 2.21 | no |
| spaces then text (line regexes) | 0.31 | 0.54 | 1.18 | 2.16 | no |
| 50k '#' | 0.13 | 0.27 | 0.67 | 2.49 | no |
| '1.' repeated | 0.15 | 0.31 | 0.67 | 2.19 | no |
| unclosed fence + n lines | 0.87 | 1.84 | 4.24 | 2.3 | no |
| realistic 20 KB reply x(n/20k) | 4.04 | 19.54 | 18.34 | 0.94 | no |
| gemini.ts:161 parseJsonText /\s*```$/ on 'a'+spaces+'x' | 877.04 | 3442.14 | 15058.3 | 4.37 | **yes** |
| gemini.ts:161 on '{' + '\n'*n + 'x' (AI output) | 1003.5 | 5737.87 | 20845.78 | 3.63 | **yes** |
| coach.ts:271 keywords split on n chars | 0.33 | 0.75 | 2.07 | 2.75 | no |
| chat.ts:158 title /\s+/g on n spaces | 0.01 | 0.03 | 0.05 | 2 | no |
| db.ts:20 /:\s*SQLITE_CONSTRAINT.*$/ on ':'+spaces | 0.05 | 0.09 | 0.19 | 2.04 | no |
| ask.js SSE /^event: (.*)$/m on long data | 0.02 | 0.04 | 0.08 | 2 | no |

Streaming repaint (`ask.js:142`): a normal 20 KB reply re-rendered every 160 chars costs 91.8 ms in total; a pathological `See [` reply of 20 KB costs 1,417 ms in total (worst frame 33 ms).

## Findings JSON

```json
[
 {
  "id": "PERF-01",
  "severity": "P1",
  "title": "`findRelated` is close to or over the Workers Free 10 ms CPU limit at its 200-row cap",
  "file": "src/coach.ts",
  "line": 310,
  "repro_steps": "Run `npx esbuild audit/perf/cpu-entry.ts --bundle --platform=node --format=esm --outfile=/tmp/perf/cpu-bundle.mjs`, then `node audit/perf/cpu.mjs /tmp/perf/explain-copy.sqlite audit/perf/fixture-export.json`, 3 runs. The rows are 200 COMPLETED decisions with dense 768-d embeddings (cloned from the seeded rows).",
  "suggested_fix": "Select only the columns the result uses: `id, title, embedding, embedding_model, wisdom_rule, json_extract(phase_1_json,'$.chosen_option'), json_extract(phase_1_json,'$.decision_statement'), json_extract(phase_2_json,'$.would_decide_again'), json_extract(phase_2_json,'$.process_improvements')`. • Score first, then build lessons only for the top 3. • Store embeddings as a Float32 BLOB: 3 KB instead of about 9.7 KB, and `new Float32Array(buf)` replaces `JSON.parse`. That removes about 90% of the CPU. • Add `INDEX (status, completed_at)` (PERF-09).",
  "evidence": "Embedding path: median 6.32 / 6.04 ms, cold 11.01 / 11.81 ms. • Keyword path (private decisions, or no embeddings): median 8.54 / 8.48 ms, cold 10.60 / 10.41 ms. • Breakdown: `JSON.parse` of the 200 embeddings is 5.5–5.7 ms, `keywordSimilarity` ×200 is 2.3–2.4 ms, cosine ×200 is 0.11 ms. • The `SELECT *` result is 2.9 MB of JSON per call, and materialising it costs another 1.5–2.9 ms by a `JSON.parse` proxy. • Measured route: 4 queries, 164 rows read (`/tmp/perf/qc.json`). • The seeded DB has 80 COMPLETED decisions (about 40% of this cost). Cost grows linearly up to the cap."
 },
 {
  "id": "PERF-02",
  "severity": "P1",
  "title": "One-shot export exceeds the 10 ms CPU limit at realistic data size and grows linearly",
  "file": "src/export.ts",
  "line": 64,
  "repro_steps": "Seed with `node audit/perf/seed.mjs http://127.0.0.1:8702`, then run `curl -b <cookie> 'http://127.0.0.1:8702/api/export?format=json'` (4,576,995 bytes) and `node audit/perf/cpu.mjs …`. Time `JSON.parse` of `/tmp/perf/export.json`.",
  "suggested_fix": "Paginate the export the same way import is chunked, e.g. `GET /api/export?part=decisions&after=<created_at>&limit=50` and `part=messages&limit=300`. The app assembles the file and Markdown from the parts, so each invocation stays at about 2 ms. Alternatively, make chat history an opt-in part of the export.",
  "evidence": "`buildExport + JSON.stringify` (200 decisions, 1,000 messages): median 7.93 / 6.63 ms, cold 9.75 / 8.84 ms. • Markdown export: median 3.87 / 3.68 ms. • Parsing the 4.6 MB result set (a proxy for D1 result materialisation): 5.16 ms median. • Together that is about 12–15 ms of CPU for one request, against a 10 ms limit. • Only 2 queries and 1,307 rows read, so this is a CPU problem, not a query problem. • Chat content is 3.5 MB of the 4.6 MB."
 },
 {
  "id": "PERF-03",
  "severity": "P1",
  "title": "Quadratic regex on Gemini output (`parseJsonText`) can burn hundreds of ms of Worker CPU",
  "file": "src/gemini.ts",
  "line": 161,
  "repro_steps": "Run `node audit/perf/redos.mjs` and `node audit/perf/stream-worst.mjs`. The input is Gemini-style JSON with a run of newlines inside it: `'{\"title\":\"x\",' + \"\\n\".repeat(n) + '\"a\":1}'`.",
  "suggested_fix": "Strip the fence without backtracking: `let s = text.trim(); if (s.startsWith(\"```\")) s = s.replace(/^```(?:json)?/, \"\").trimStart(); if (s.endsWith(\"```\")) s = s.slice(0, -3).trimEnd();`. Verified: 32k newlines takes 0.0 ms and fenced input still parses. Optionally reject Gemini text over about 64 KB before parsing.",
  "evidence": "2k newlines: 2.1 ms. 8k: 30.9 ms. 16k: 120.5 ms. 32k: 477 ms. Growth is ×4 per doubling (`/tmp/perf/redos.txt`, `/tmp/perf/stream-worst.txt`). • Runaway whitespace until the max-token cutoff is a known Gemini JSON-mode failure. When it happens, the invocation goes over the 10 ms limit instead of returning a clean 502 `ai_error`. • On `/complete` the audit runs inline after `completeDecision` has already committed (`src/decisions.ts:251-255`). If the limit kills the invocation there, the phone gets an error for a review that was actually saved. This consequence comes from the code path; I couldn't reproduce it on Cloudflare."
 },
 {
  "id": "PERF-04",
  "severity": "P1",
  "title": "`GET /api/decisions` returns about 10× the data the Log needs, and the phone rewrites it into localStorage",
  "file": "src/db.ts",
  "line": 94,
  "repro_steps": "`curl -b <cookie> -H 'Accept-Encoding: gzip' http://127.0.0.1:8702/api/decisions`, then compare with a slim projection (`/tmp/perf/list.json`). In the browser, `audit/perf/browser.py` measures the `saveDecision`-equivalent parse and write of `dl:list`.",
  "suggested_fix": "Add a summary query for the list: `SELECT id,title,status,is_private,impact_type,locked_at,review_date,completed_at,updated_at,wisdom_rule, json_extract(ai_audit_json,'$.quadrant') AS quadrant, phase_1_json FROM decisions …`. Drop `phase_1_json` too if you compute `lock_progress` server-side. • Keep full decisions only under `d:<id>`. • In `saveDecision`, update the summary entry in place.",
  "evidence": "200 items: 743,224 bytes of JSON (119,530 B gzip on the wire). Breakdown: phase1 411 KB, phase2 134 KB, audit 41 KB. • The ten fields Log uses, plus `quadrant` and progress, are 72,905 bytes. • `SELECT *` also pulls 140 embeddings (about 1.35 MB) from D1 into the Worker on every Log open, and `toDecision` parses 5 JSON columns per row: 1.3–1.5 ms of CPU at 200 rows, linear in size. • The phone stores 726k chars in `dl:list` on every Log visit. • Every draft autosave (700 ms debounce, `public/js/decision.js:151,163`) calls `store.saveDecision`, which parses and rewrites the list: 4.2 ms at 1× and 15.2 ms at 4× CPU per call."
 },
 {
  "id": "PERF-05",
  "severity": "P1",
  "title": "App open runs three serial API round trips before the list request starts",
  "file": "public/js/main.js",
  "line": 157,
  "repro_steps": "`python3 -I audit/perf/browser2.py http://127.0.0.1:8702` adds 150 ms to every `/api` response (a typical phone to edge to D1 round trip) and reads Resource Timing.",
  "suggested_fix": "Drop the `/api/auth/session` pre-check: `/api/decisions` already answers 401 `signed_out`, which `api.js` turns into the sign-in screen. • Start `refreshSettings()` and the list fetch in parallel, and don't block the first paint on `syncDrafts()`.",
  "evidence": "Run 1: `/api/auth/session` 167→344 ms, then `/api/settings` 346→511 ms, then `/api/decisions` 514→705 ms. Runs 2 and 3 show the same strictly serial chain (`/tmp/perf/ui/browser2.json`). The list can't start until two full RTTs have passed. Locally (RTT ≈ 0) the Log first meaningful render is 297 ms median at 1× and 506 ms at 4× CPU."
 },
 {
  "id": "PERF-06",
  "severity": "P1",
  "title": "Network-first service worker has no timeout, so the app stays blank on a hanging network even though the shell is cached",
  "file": "public/sw.js",
  "line": 31,
  "repro_steps": "`audit/perf/browser2.py`, \"lie-fi\" section: sign in, reload so the SW controls the page and Cache Storage holds the 13 shell files, then make every request hang via `ctx.route('**/*', no response)` and reload.",
  "suggested_fix": "Race the network against a timeout for navigations and shell files, e.g. `Promise.race([fetch(req), timeout(3000)])`, then fall back to `caches.match(key)` and keep updating the cache in the background. Or serve shell files stale-while-revalidate and bump `CACHE` per release.",
  "evidence": "`{\"rendered\": false, \"gave_up_after_ms\": 20002, \"error\": \"Page.goto: Timeout 20000ms exceeded.\"}`. Nothing rendered in 20 s. In the same session, true offline (`set_offline(True)`) rendered the cached app with its offline banner at once (`sw_update.offline_app_rendered: true`, `/tmp/perf/ui/browser.json`). On a weak cellular signal the home-screen app shows a white screen until the OS gives up on TCP."
 },
 {
  "id": "PERF-07",
  "severity": "P2",
  "title": "`markdown.js` link regex is quadratic on `[` runs and on unclosed URLs",
  "file": "public/js/markdown.js",
  "line": 13,
  "repro_steps": "`node audit/perf/redos.mjs`; `node audit/perf/stream-worst.mjs`",
  "suggested_fix": "Use `/\\[([^\\[\\]\\n]+)\\]\\((https?:\\/\\/[^\\s()\\[\\]]+)\\)/g`. Verified: 200k `[` takes 0.3 ms, `[a](http://x`×n takes 0.3 ms, and normal links render the same. Also cap the incremental re-render, e.g. render the finished paragraphs once and only re-render the tail.",
  "evidence": "50k `[`: 1,010 ms. 100k: 4,105 ms. 200k: 18,120 ms (×4.41 per doubling). • `[a` repeated: 517 / 2,317 / 8,244 ms. • `[a](http://x` repeated: 110 / 453 / 1,755 ms. • A 20 KB reply made of `See [`: 32 ms per render. While it streams, `ask.js:142` re-renders the whole text every frame, which adds up to 1,417 ms of main-thread time on desktop at 1×. • All the other inputs (`*`, `_`, backticks, `**a`, nested lists, long lines, `#`, unclosed fences) are linear. • The input is Gemini text only (user bubbles are escaped, not rendered), so this needs a pathological reply."
 },
 {
  "id": "PERF-08",
  "severity": "P2",
  "title": "Opening a long Ask thread renders every message at once, with a 194 ms long task at 4× CPU",
  "file": "src/chat.ts",
  "line": 97,
  "repro_steps": "`audit/perf/browser.py` opens the seeded thread with the most content (91,510 B, 20 messages).",
  "suggested_fix": "Return the latest 30 messages with a \"load earlier\" cursor (`WHERE thread_id=? AND (created_at,rowid) < (?,?) ORDER BY … DESC LIMIT 30`). Optionally add `content-visibility: auto` on `.msg` so off-screen bubbles skip layout.",
  "evidence": "At 1×: 99 ms wall, no long task, 1,415 DOM nodes. • At 4× CPU: 351 ms wall, one long task of 194 ms, layout 190 ms, style recalculation 57 ms. • Scrolling the thread afterwards: 0 long tasks. • Cost grows linearly with thread length because there's no LIMIT or pagination."
 },
 {
  "id": "PERF-09",
  "severity": "P2",
  "title": "`ORDER BY completed_at` sorts every COMPLETED row in a temp B-tree, so `LIMIT 200` can't stop early",
  "file": "src/coach.ts",
  "line": 310,
  "repro_steps": "`python3 -I audit/perf/explain.py /tmp/dl-state-8702/v3/d1/miniflare-D1DatabaseObject/*.sqlite`",
  "suggested_fix": "Add migration `0002`: `CREATE INDEX idx_decisions_status_completed ON decisions (status, completed_at); CREATE INDEX idx_decisions_status_updated ON decisions (status, updated_at);`.",
  "evidence": "All three queries plan as `SEARCH decisions USING INDEX idx_decisions_status_review (status=?) ; USE TEMP B-TREE FOR ORDER BY`. For `findRelated` the sort holds full rows, about 15 KB each including the embedding. • Rows read equals the total COMPLETED count (164 for related at 80 completed, because two statements share the request). • With `CREATE INDEX idx_dec_status_completed ON decisions (status, completed_at)` the plan becomes `SEARCH decisions USING INDEX idx_dec_status_completed (status=?)`, with no temp B-tree. Same fix for `listDecisions(status)` with `(status, updated_at)`."
 },
 {
  "id": "PERF-10",
  "severity": "P2",
  "title": "Chat \"Use my decisions\" loads 100 full rows (embeddings included) to keyword-rank them on two fields",
  "file": "src/chat.ts",
  "line": 58,
  "repro_steps": "`npx vitest run audit/perf --silent=false`, route `POST /chat/threads/:id/messages (use_history)`.",
  "suggested_fix": "Select `id, title, status, phase_1_json, json_extract(phase_2_json,'$.actual_outcome'), json_extract(phase_2_json,'$.would_decide_again')` and leave out `embedding`, `ai_audit_json`, `triage_json` and `challenge_json`.",
  "evidence": "7 queries (10 statements), 293 rows read, against 26 rows read without history. `SELECT *` brings up to 100 × (about 3.6 KB JSON + 9.7 KB embedding), about 1.3 MB, into the Worker. The scoring itself is about 1.0–1.1 ms."
 },
 {
  "id": "PERF-11",
  "severity": "P2",
  "title": "localStorage grows about 3.6k chars per decision, plus per-decision copies, and quota errors are swallowed",
  "file": "public/js/store.js",
  "line": 16,
  "repro_steps": "`audit/perf/browser.py` (localStorage section) and `audit/perf/browser2.py` (`ls_quota`).",
  "suggested_fix": "Store the slim list (PERF-04). Keep at most N `d:<id>` copies, LRU or only drafts and pending reviews. Surface write failures, for example with a one-time toast.",
  "evidence": "After opening 10 decisions: 13 keys, 776,955 chars. `dl:list` is 726,193 chars (3,631 per decision) and the `d:<id>` copies are 49,955. • Chrome's quota is about 5.24M chars (4.51M free plus 0.73M used). `dl:list` alone runs out of room at about 1,440 decisions, sooner as `d:<id>` copies pile up (they're never pruned). • When writes fail, the offline copy goes stale silently. • PERF-04's slim list reduces this about 10×."
 },
 {
  "id": "PERF-12",
  "severity": "P2",
  "title": "`promoteDue` UPDATE runs on every read (list, get, start-review, complete)",
  "file": "src/decisions.ts",
  "line": 161,
  "repro_steps": "Query-count test: `GET /api/decisions` runs 3 queries (session, `UPDATE … PENDING_REVIEW`, `SELECT *`), and `GET /api/decisions/:id` runs the same 3.",
  "suggested_fix": "Run `promoteDue` once per day: a Cron Trigger (free), or a guard on a `settings.last_promote_day` value. Or derive \"due\" at read time (`status='LOCKED' AND review_date <= ?`) without writing.",
  "evidence": "The UPDATE is cheap (`SEARCH … USING COVERING INDEX idx_decisions_status_review`, 0 rows written when nothing is due). But it adds a write and an extra round trip to every read path, and it would pin reads to the primary if D1 read replication or the Sessions API is ever enabled."
 },
 {
  "id": "PERF-13",
  "severity": "P2",
  "title": "A single chat reply over 24,000 chars wipes all chat history from the next request",
  "file": "src/chat.ts",
  "line": 147,
  "repro_steps": "Run the exact copy of the loop in Node: `node -e '…'` with the newest message at 25,000 chars, then a short user turn and a short model turn.",
  "suggested_fix": "Truncate an oversize message, e.g. keep its first 4k and last 4k chars, instead of `break`. Or always include the newest model turn, trimmed.",
  "evidence": "Output: `prior turns sent: 0`. • On the seeded threads (5–21 KB replies) 6–10 of the 20 fetched turns fit, median 17.9k chars, so the budget works in normal cases. • Gemini replies have no length cap, though, and a follow-up such as \"what about point 3?\" then reaches Gemini with no context."
 },
 {
  "id": "PERF-14",
  "severity": "P2",
  "title": "All 8 modules load eagerly through a 3-level import chain, with no `modulepreload`",
  "file": "public/js/main.js",
  "line": 2,
  "repro_steps": "`audit/perf/browser.py`: 15 requests per Log load. gzip sizes from the bundle step.",
  "suggested_fix": "Add `<link rel=\"modulepreload\">` for the 8 modules in `index.html` (one RTT level instead of 3). Load `decision.js`, `ask.js` and `wisdom.js` with `import()` from the router.",
  "evidence": "Every load fetches index.html, then main.js, then 7 modules, then markdown.js (via ask.js): 3 sequential RTT levels, 35.9 KB gzip in total. • `decision.js` (32.5 KB raw, 9.3 KB gz, 26% of the JS) and `ask.js` / `markdown.js` aren't needed for the Log screen. • `max-age=0, must-revalidate` means each launch revalidates all 12 static files."
 },
 {
  "id": "PERF-15",
  "severity": "P2",
  "title": "`/api/import` ignores messages whose thread exists only in the database (doesn't match the code comment)",
  "file": "src/export.ts",
  "line": 336,
  "repro_steps": "Import 50 threads plus 500 messages. POST `/api/import` with `chat_threads: []` and the next 500 messages for those threads.",
  "suggested_fix": "Also look up the distinct `thread_id`s of the messages: `existingIds(db, \"chat_threads\", [...new Set(messages.map(m => m.thread_id))])`. The app can then stop resending threads.",
  "evidence": "The first run of `audit/perf/seed.mjs` printed `{ chat_threads: 0, chat_messages: 0 }` for part 2. The server skipped all 500 messages as \"invalid or its chat is missing\", and `SELECT COUNT(*) FROM chat_messages` returned 500 instead of 1,000. • The app is not affected: `public/js/wisdom.js:221-222` resends every thread with each message part. • That workaround makes each 500-message part carry all threads again and re-run the thread lookup. • The comment at `export.ts:334` says \"whose thread exists in the file or the database\"."
 }
]
```
