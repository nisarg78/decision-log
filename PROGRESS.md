# Progress log (append-only)

## Task 1: Worker skeleton (passing)
- Worker + static assets (`run_worker_first: ["/api/*"]`), D1 binding `DB`, noindex everywhere, strict CSP in `public/_headers`.
- Decision: README will have the user create D1 explicitly (auto-provisioning + `migrations apply --remote` before first deploy is undocumented).
- UNVERIFIED: real deploy to the user's Cloudflare account.

## Task 2: D1 schema and lock triggers (passing)
- `migrations/0001_init.sql`: decisions (+ `is_private`, `embedding_model`), settings, sessions, login_attempts, chat_threads, chat_messages; 6 indexes.
- New trigger: private decisions can never hold an embedding (DB-level privacy guarantee).
- Tests run in workerd via `@cloudflare/vitest-plugin` (the old `vitest-pool-workers` package is deprecated). Mutation check confirmed tests catch a missing trigger.

## Task 3: Passphrase sign-in (passing)
- SHA-256 + `crypto.subtle.timingSafeEqual`; random 32-byte session token in an HttpOnly/Secure/SameSite=Strict cookie (180 days, renewed daily on use); only its hash stored.
- Per-IP: 10 failures per 15 min, then a sliding 15-min cooldown. Global: 100 failures per hour pauses sign-in for 15 min.
- Extra: cross-origin state-changing requests are refused (403); unknown routes return 401 when signed out so route names aren't revealed; APP_PASSPHRASE must be at least 16 characters.

## Task 4: Decisions API (passing)
- Ported v1 validation/state machine to TypeScript; added `PUT /privacy`, `lock_progress` (X of 7) on every decision.
- Fix found while porting: Workers run on UTC, so "today" now comes from the phone's `X-Local-Date` header (trusted only within 1 day of UTC).
- New rule: the chosen option must be one of the listed options.
- Self-review caught a test that dropped a trigger to simulate time passing; replaced with an honest one-day-ahead test.

## Task 8: Export and import (passing)
- `GET /api/export?format=json|md`, `POST /api/import`. JSON includes decisions, chat_threads, chat_messages, settings; embeddings are left out (large; rebuilt later).
- Import walks locked/completed decisions forward from DRAFT so every trigger still applies; `INSERT OR IGNORE` only; existing ids skipped.
- Defense in depth found during self-review: follow-up import steps only touch rows carrying an `__importing__` marker, so existing rows stay untouched even if the id check failed (proved with a probe).
- D1 counts a whole `db.batch()` as one query; import is capped at 50 decisions per request and the app will split bigger files.

## Gate A: green
- tsc (src + tests) 0 errors; Vitest 47/47 across schema, auth, auth-global, decisions, export.

## Task 5: Gemini client (passing)
- `src/gemini.ts`: one door (`openAi`) refuses before any network call when private / AI off / no key. Timeouts 45 s; one 429 retry honouring Retry-After or Google's `retryDelay` (waits up to 8 s, otherwise reports the wait).
- `src/settings.ts`: AI on/off, default tier, model overrides (validated ids) on top of wrangler.jsonc defaults; `GET/PUT /api/settings`.
- Tests use a fake Gemini that intercepts fetch and counts calls.

## Task 6: Decision coach (passing, 2 attempts)
- Ported prompts (triage, challenge, audit) + new Quick Dump structuring prompt; PROMPT_VERSION 2026-12-19.v2. Tiers: fast = structure/triage, balanced = challenge/audit, deep = challenge on tattoos.
- Lock stores an embedding in the background (ctx.waitUntil); completion runs the audit; both skip private decisions; failures never lose data.
- Attempt 1 failed for real reasons: tests were reaching the real network once lock/complete called Gemini, queued fake Responses crossed request contexts, and a ranking test was crowded by earlier data. Fixed with a permanent per-file network guard, lazily built fake responses, and an un-truncated ranking check.

## Task 7: Ask Gemini chat (passing)
- Threads + messages in D1; replies streamed as SSE (delta / done / error). The whole stream job runs in ctx.waitUntil, so closing the app mid-reply still saves the full answer (tested by cancelling after the first chunk).
- "Use my decision history": non-private wisdom rules + top 3 relevant non-private decisions by keyword (no embedding quota spent); private rows excluded in SQL.
- One test bug fixed: the system prompt legitimately mentions the history tag; the check now looks only at conversation turns.

## Gate B: green
- Vitest 86/86: private = 0 Gemini calls (incl. embeddings), AI off = 0 calls, 429 retried once, mismatched embedding model skipped, history excludes private, streamed replies saved.

## Tasks 9–13: web app (passing)
Built together because the screens share one shell; each task has its own checks in `scripts/ui_check.py`.
- **9 Shell:** `public/` is vanilla ES modules, no build step. One `<script type="module">`; no inline scripts, handlers or style attributes (checked statically). Bottom sheets (`<dialog>`) for every confirmation. Gemini replies go through `js/markdown.js`, which escapes all HTML before applying Markdown.
- **10 Capture:** Quick Dump → coach structures the note into a draft (or keeps it as context when AI is off/private). 3 steps with ticks, "X of 7 done", lock sheet in margin red.
- **11 Review:** Original | Reflect | Audit tabs; 2×2 grid Earned / Bad Luck / Lucky / Lesson.
- **12 Offline:** service worker caches the app shell (network-first, `/api` never cached). Drafts and reflections live in localStorage until synced; banner says "saved on this phone only"; reconnect syncs; lock/complete need the server and say why.
- **13 iPhone polish:** 44px targets, 17px inputs, `100dvh`, safe areas, `touch-action: manipulation`, reduced motion.
- Local test rig: `scripts/dev-fresh.sh` (empty local D1 + `scripts/fake-gemini.mjs`), via an optional `GEMINI_BASE_URL` var used only locally. A first CSP test also showed the policy blocks injected stylesheets.

## Gate C: green
- `scripts/ui_check.py`, light + dark at 390×844, from an empty database: 47 checks, 0 problems (0 console errors, 0 failed requests, 0 CSP violations, 0 overflow, 0 small targets, 0 contrast failures). The auditor itself was mutation-tested and catches planted defects.
- tsc + Vitest still green (86/86).

## Gate C+: skeptical screenshot review (1 iteration)
Reviewed every key screen (login, empty log, capture, coach, lock sheet, locked, review, offline review, audit, ask, wisdom, settings, offline draft, log) in light and dark.
- P1 fixed: new screens kept the previous screen's scroll position, so after locking you landed at the bottom of the Locked screen with the confirmation and title off-screen. `frame()` now starts every screen at the top.
- P1 fixed: on the sign-in screen the red margin rule ran through the heading and passphrase box; content now starts right of the rule.
- P2 fixed: spacing under the Unlock button.
- P2 left as is: a "Locked." toast repeats the on-screen confirmation; the native checkbox for "Keep private" could be a styled switch.
- Rerun of `scripts/ui_check.py` (light + dark, empty database): PASS, 0 problems.

## Task 14: Gemini check, README (passing)
- `POST /api/settings/check-gemini`: list models → mark active ids → one tiny generate + one tiny embed. Sends nothing from your log; refuses with no call when AI is off; needs a session. 5 tests, and a mutation (always "listed") makes one fail.
- Settings → Models → **Test Gemini & list models** shows ✓/✗ per tier and the models your key can use (tap to copy).
- `scripts/check-gemini.mjs` checks the same from a terminal and reads model ids from `wrangler.jsonc`.
- README: browser-only (Option A) and PowerShell (Option B) setup, random Worker name, passphrase rules, Cloud Billing for the paid-tier privacy terms, 2-minute iPhone checklist, troubleshooting that matches the app's real messages.
- Added `.npmrc` (`legacy-peer-deps=true`) so installs, including Workers Builds, don't trip on the test plugin's peer range.

## Gate D: green (full regression)
- tsc (src + tests): PASS. Vitest: 91/91 across 9 files.
- `scripts/ui_check.py`, light + dark, empty database: PASS, 0 problems (49 checks, including the new Test Gemini button).
- `wrangler deploy --dry-run`: 82.91 KiB (gzip 23.43 KiB); bindings DB, ASSETS and the 5 model vars.
- Not verifiable here: a live deploy, a real Gemini call, and the on-iPhone checks. See the README checklist.

## Pre-deploy audit and polish (QA, red team, performance, design)
Six independent auditors (security, chaos, performance, real user, design/a11y, release) found 117 items:
3 P0, 47 P1, 67 P2. All P0s and every P1 not demoted are fixed in small commits, each P0 and security/chaos
fix with a permanent regression test. Full detail in `audit/SUMMARY.md` and `audit/findings.json` (not in the zip).
Final checks: `npm run check` (tsc app + tests, Vitest 135/135, ReDoS), `scripts/ui_check.py` light + dark 0 problems,
`scripts/viewport_check.py` 80 screens 0 problems, `wrangler deploy --dry-run` 95.00 KiB.
New migrations: `0002_draft_version.sql` (versioned drafts), `0003_session_passphrase.sql` (passphrase change signs out).
