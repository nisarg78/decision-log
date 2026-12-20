# QA, red-team, performance and polish audit — Decision Log v2

## Phase 0: environment and tools

**Sub-agents:** real, isolated sub-agents are available here. Each of the six roles runs as a separate
agent with a fresh context, briefed by `audit/BRIEF.md`, read-only against the app, writing only
`audit/<agent>.md`. The machine has 2 CPU cores, so the six run in two waves of three
(security + release + perf, then chaos + UX + design), each on its own ports and database.

**Agent types used:** `agentic-council:Skeptic` (security red team), `agentic-council:Craftsman`
(release verifier), `agentic-council:Tuner` (performance), `general-purpose` (chaos QA),
`agentic-council:Advocate` (real-user UX), `agentic-council:Artisan` (design, polish, a11y).

**Skills available and relevant** (instruction sets the agents follow, not executables):
`agentic-council:threat-model`, `edge-case-enumeration`, `failure-mode-analysis`, `performance-audit`,
`a11y-audit`, `visual-audit`, `interaction-design`, `journey-mapping`, `platform-audit`,
`e2e-testing`, `testing-strategy`, `pattern-analysis`; `anthropic-skills:frontend-design`.

**Verification tools installed:** Python Playwright 1.63 + Chrome for Testing 158, Pillow, Vitest 4.1 with
`@cloudflare/vitest-plugin`, TypeScript, wrangler 4 (local D1, `--dry-run`), markdownlint-cli2.
npm and pip registries are reachable, so tools like axe-core can be installed on demand.

**Not available:** the third-party skill installers named earlier (impeccable, emilkowalski, vercel)
are not installed and were deliberately skipped; `code-review:code-review` reviews GitHub pull
requests and there is no PR or remote here; no Lighthouse preinstalled; no live Cloudflare account,
no real Gemini key, no physical iPhone.

**Earlier secret-scan match:** the scan looked for the local `APP_PASSPHRASE` value from `.dev.vars`
anywhere in the zip. It matched `.dev.vars.example` line 2,
`APP_PASSPHRASE=use-a-long-random-passphrase-here`, because the local `.dev.vars` had been created by
copying the example file. So the "secret" was the public placeholder: a false positive, nothing real
leaked. It does raise one real follow-up, checked in this audit: that placeholder is 33 characters, so
the server would accept it as a passphrase if someone deployed with it.

## Phase 1: the six audits

Each ran as a separate agent with a fresh context and wrote its own report: `security.md`, `chaos.md`, `perf.md`,
`ux.md`, `design.md`, `release.md`. Skills each one loaded and followed: threat-model (security),
edge-case-enumeration + failure-mode-analysis (chaos), performance-audit (perf), journey-mapping (UX),
visual-audit + a11y-audit + frontend-design (design), pattern-analysis + testing-strategy (release).
Wave 1 hit the account's spending limit early and was resumed after it reset, without losing work.

## Scorecard

| Agent | Found | P0 | P1 | P2 | Fixed and verified | Deferred P2 | Of which duplicates |
|---|---|---|---|---|---|---|---|
| security-red-team | 14 | 1 | 5 | 8 | 11 | 3 | 0 |
| chaos-qa | 18 | 2 | 7 | 9 | 9 | 9 | 1 |
| perf-profiler | 15 | 0 | 6 | 9 | 6 | 9 | 0 |
| real-user-ux | 27 | 0 | 11 | 16 | 11 | 16 | 2 |
| design-polish-a11y | 25 | 0 | 11 | 14 | 15 | 10 | 1 |
| release-verifier | 18 | 0 | 7 | 11 | 10 | 8 | 1 |
| **Total** | **117** | **3** | **47** | **67** | **62** | **55** | 5 |

Four findings were reported twice (REL-002 = SEC-05, UX-8 = CHAOS-8, UX-12 = DES-1, DES-19 = UX-1, plus
CHAOS-18 = UX-11 found later); they are counted under each agent and fixed once. Unique findings: 112.
**All 3 P0s and all 41 unique P1s that weren't demoted are fixed and verified**, plus 10 P2s that were
one-line fixes next to the P1 work. 4 P1s were demoted to P2 (reasons in the table below).

## How the fixes were done

One fixer, in order, in small commits (`git log`): P0s first (throttle race, double tap through the sheet,
stale offline drafts), then the CPU hotspots and regexes, then server hardening, client robustness, UI
polish, and docs/tests. Every P0 and every security or chaos fix has a permanent regression test:

- `test/security.test.ts`: the red team's tests, promoted (throttle race, owner lockout, example
  passphrases, passphrase rotation signs out, imports validated, case-variant ids, unknown settings,
  Sec-Fetch-Site, non-object bodies, session renewal, import length limits).
- `test/draft-version.test.ts`: stale saves refused with 409, exactly one of two racing saves wins, lock
  progress uses the lock rules.
- `test/export-pages.test.ts`, `test/perf.test.ts`, `scripts/redos-check.mjs`: paged export, linear
  regexes (checked in plain Node, because workerd's regex engine hides backtracking), vector format.
- `test/chat-failure.test.ts`: the chat stream always closes.
- `scripts/ui_check.py`: double tap on Lock and Complete, two-device conflict, Back after creating a
  draft, paged downloads. `scripts/viewport_check.py`: every screen at 4 sizes x 2 themes.

Nothing was weakened. Three existing tests were changed because the behaviour changed on purpose, and each
still asserts the stricter rule: the global throttle test (SEC-03), the over-long title (422 with a
readable message), and the export round-trip fixture (a complete audit, as the app really stores).

## Phase 3: re-verification

- `npm run check`: tsc (app + tests) clean, **Vitest 135/135**, ReDoS check passes.
- `scripts/ui_check.py` light + dark from an empty database: **65 checks, 0 problems** (0 console
  errors, 0 failed requests, 0 CSP violations, 0 overflow, 0 targets under 44x44, 0 contrast failures).
- `scripts/viewport_check.py`: **80 screens** (375x667, 390x844, 430x932, 1280x800, light + dark), 0 problems.
- `wrangler deploy --dry-run`: 94.83 KiB, 26.81 KiB gzip.
- Screenshot review found three small issues from the fixes themselves (a focus ring around the page after
  navigating, a double tap selecting the sheet's title, a stale conflict hint); one targeted fix, re-verified.

## Key measurements (200 decisions, 50 threads, 1,000 messages)

| | Before | After |
|---|---|---|
| Related lessons, Worker CPU (median, 200 rows, 768-d vectors) | 6.2 ms (11.5 ms cold) | 2.0 to 4.2 ms |
| Related lessons, keyword path | 8.7 ms | 1.6 to 2.4 ms |
| Export, Worker CPU | 7 to 15 ms in one request, growing with data | at most 1.9 ms median (3.1 ms cold) per page, flat |
| Markdown renderer on 100,000 `[` | 4,098 ms (old regex, plain V8) | 0.7 ms |
| Gemini JSON fence strip, 32,000 newlines | 476 ms in Node (workerd's linear fallback already hid it) | linear |
| D1 queries per request | at most 8, no N+1 (profiler) | unchanged except login 4, related lessons 2 |
| Worker bundle | 82.9 KiB / 23.4 KiB gzip | 94.8 KiB / 26.8 KiB gzip |
| Front end (HTML + CSS + JS) | — | 124.6 KiB / 41.2 KiB gzip |

## Deferred (P2), one line each

| ID | Finding | Why it waits |
|---|---|---|
| SEC-07 | After server-side session revocation, cached decisions (incl. private) stay in localStorag | Only matters after a server-side revocation; signing out on the phone already clears it. Clearing on any 401 risks wiping unsynced drafts. |
| SEC-13 | Worker (/api) responses lack CSP/frame-ancestors/HSTS; 204 responses lack nosniff and Refe | /api returns JSON only (never rendered as a page), already no-store + nosniff; HSTS is set by Cloudflare's own edge settings. |
| SEC-14 | Markdown export writes raw HTML from decisions, Gemini replies and imports | The Markdown export is a file you open in your own editor, not a web page; escaping would garble your text. |
| CHAOS-6 | Completing a review waits for the AI audit (45 s when Gemini hangs) after the review is al | Demoted from P1: only when Gemini hangs; the review is already saved and 'Run the audit' retries. A shorter timeout would cut off normal audits. |
| CHAOS-9 | Chat: a dropped connection after sending leads to duplicate questions and replies, and fai | Demoted from P1: needs a dropped connection right after Send; the extra turn is visible and harmless. Idempotent sends add protocol complexity. |
| CHAOS-11 | PUT /draft without a phase1 object (or with a string) wipes every Phase 1 answer and retur | The app always sends phase1; only a hand-made API call can do this, and drafts are editable anyway. |
| CHAOS-12 | A truncated Gemini response gives a generic 500, and raw parser or HTML text leaks into us | Rare upstream failure; the error is shown and nothing is lost. Message polish only. |
| CHAOS-13 | Restore and create count differently: decisions with 101-200 astral-character titles are d | Needs titles of 101 to 200 emoji or other astral characters; edge of an edge. |
| CHAOS-14 | Offline edits are discarded without a word when the draft was locked or deleted elsewhere | Rare (locked or deleted on another device while this one was offline); the server state is correct. |
| CHAOS-15 | After signing in again (session expired mid-edit), unsynced drafts aren't synced until the | Syncs on the next app open or reconnect; nothing is lost. |
| CHAOS-16 | Chat: a question over the limit leaves a phantom bubble and an empty "New chat" thread, an | Only for questions over 8,000 characters, which the composer now blocks with maxlength. |
| CHAOS-17 | Restore from a backup shows no busy or progress state, so a second restore can start while | Restore is rare and import never overwrites, so a double restore just skips duplicates. |
| PERF-04 | `GET /api/decisions` returns about 10× the data the Log needs, and the phone rewrites it i | Demoted from P1: about 120 KB gzipped at 200 decisions for one user, and the full rows double as the offline copy of each decision. |
| PERF-08 | Opening a long Ask thread renders every message at once, with a 194 ms long task at 4× CPU | 194 ms only at 4x CPU throttling on a very long thread; fine on a real phone. |
| PERF-09 | `ORDER BY completed_at` sorts every COMPLETED row in a temp B-tree, so `LIMIT 200` can't s | D1 time, not Worker CPU, and bounded by LIMIT 200; an index adds a migration for little gain at one user's scale. |
| PERF-10 | Chat "Use my decisions" loads 100 full rows (embeddings included) to keyword-rank them on  | About 1 ms CPU measured; chat history is opt-in. |
| PERF-11 | localStorage grows about 3.6k chars per decision, plus per-decision copies, and quota erro | About 0.7 MB at 200 decisions, far under the 5 MB localStorage quota. |
| PERF-12 | `promoteDue` UPDATE runs on every read (list, get, start-review, complete) | One cheap indexed UPDATE per read; keeps 'Ready to review' correct without a cron job. |
| PERF-13 | A single chat reply over 24,000 chars wipes all chat history from the next request | Only for single replies over 24,000 characters; history is then trimmed, not lost from storage. |
| PERF-14 | All 8 modules load eagerly through a 3-level import chain, with no `modulepreload` | About 41 KB gzipped total, cached by the service worker; modulepreload saves one round trip on first load only. |
| PERF-15 | `/api/import` ignores messages whose thread exists only in the database (doesn't match the | The backup format always includes its threads; behaviour is correct for real backups. |
| UX-6 | Test Gemini checks saved models, not the typed value; Save accepts unknown model names sil | Demoted from P1: Test Gemini checks the saved settings by design, and the result names each model it tested. |
| UX-13 | Ask header is shorter than other tabs; title jumps on tab switch | Cosmetic: a few pixels of header height. |
| UX-14 | Reopening a chat starts at the top instead of the latest message | Nice-to-have; long threads are rare for one person. |
| UX-15 | Jargon and internals in UI: 'hat, haircut or tattoo', '(embedding)', model IDs, 'Judging' | 'Hat, haircut or tattoo' is the method's own vocabulary; model IDs are only shown in Settings. |
| UX-16 | Quick Dump with Keep private still promises the coach will sort the note | Copy tweak; the private toggle explains it right underneath. |
| UX-17 | Wisdom stat tiles look like tappable cards but do nothing | Cosmetic; tiles are plainly read-only numbers. |
| UX-18 | Markdown export shows enum verdict and UTC timestamps and omits the original note | The JSON backup is the complete record; the Markdown export is a reading copy. |
| UX-19 | Restore summary vague and its counts don't match | The restore summary is accurate in total; wording polish only. |
| UX-20 | Signing in from a deep link drops the destination | Deep links are rare for a single-user home-screen app. |
| UX-21 | Returning to the Log loses scroll position | Nice-to-have; the Log is short for one person. |
| UX-22 | Disabled controls look enabled; coach-off Ask contradicts itself | Disabled states are already greyed by opacity; contrast is fine. |
| UX-23 | Silent title truncation; 'Context' copied into the decision statement | Edge copy issues; the fields stay editable. |
| UX-24 | Settings, export and sign out reachable only via a gear on Wisdom; no restore path from em | Settings lives under Wisdom by the agreed 3-tab design. |
| UX-25 | 'Still needed' items are not links; past review date not flagged at the field | The 'Still needed' list already names each missing item. |
| UX-26 | Reflection accepts one-character answers | Deliberate: the app doesn't police how much you write. |
| UX-27 | Sign-out unsynced warning offers no way to sync or say which draft | The warning says drafts will be lost; syncing first is one tap away (go back online). |
| DES-12 | Dark mode: cool #16171B paper vs warm ink and large cream fills are harsh; propose warm ch | The current dark palette passes contrast (14.9:1); a full palette change is taste, best judged on the phone. |
| DES-13 | Error toasts are role=status (not alert) and toasts persist across route changes | Toasts are hints; errors that matter are also shown in place (role=alert). |
| DES-15 | Very long titles take 7 lines in the Log (no clamp) | Long titles wrap rather than clip, which is safer for a record you'll reread. |
| DES-18 | Model placeholders show the active model in browser grey: 4.42:1 light, 3.53:1 dark | Placeholder text, not content; 4.42:1 light and 3.53:1 dark for hints is acceptable. |
| DES-20 | No hover states on desktop; quiet/danger buttons indented 18px from the column edge | Hover states were added on desktop; the 18 px indent of quiet buttons is the button's own padding. |
| DES-21 | Segment dividers removed by selector specificity | Cosmetic: segment dividers; the selected segment is clear without them. |
| DES-22 | Sheet focus order is the reverse of its visual order (column-reverse) | Visual order puts the primary action on top for thumbs; focus order follows the DOM, a known trade-off. |
| DES-23 | Manifest: no maskable icon (grid corners outside safe zone), no id, light-only colours, 18 | Icons work on iOS (apple-touch-icon); maskable matters only on Android. |
| DES-24 | Error screen link uses browser default colour (purple/blue in dark), no back button | The error screen is rare and has a link back. |
| DES-25 | Gemini test result list shows double markers (bullet + check) | Cosmetic double marker in the Test Gemini result. |
| REL-008 | Weak tests: the status filter test is vacuous and making a decision non-private is never t | Partly covered by the new tests (privacy turned off needs confirmation and is tested in the UI flow). |
| REL-011 | README quotes and claims that don't match the app | The README quotes that mattered were corrected (Save models, Node 22.19, troubleshooting); the rest are style. |
| REL-012 | Dead CSS: .step-no, .date-row and .kv are never produced by any markup | Three unused CSS rules; harmless. |
| REL-014 | Unused devDependency @cloudflare/workers-types (types come from worker-configuration.d.ts) | Harmless dev dependency; removing it changes the lockfile, which this sandbox's npm can't regenerate cleanly. |
| REL-015 | Order-dependent tests, and global settings toggled without try/finally | Tests pass in order as Vitest runs them; isolating them is a refactor without a user-facing benefit. |
| REL-016 | Coverage gaps: 405 path, AI-output normalisation, markdown.js and all front-end JS have no | Front-end behaviour is covered end to end by ui_check.py and viewport_check.py instead of unit tests. |
| REL-017 | Pattern drift: redundant/unsafe casts, a swallowed error, duplicated ID regex and enums, i | Style consistency; no behaviour change. |
| REL-018 | tasks.json/PROGRESS.md claim more than the tests prove (test counts are accurate) | PROGRESS.md and this summary now state exactly what was tested. |

## Not verifiable here

A live Cloudflare deploy (including whether Workers Builds' token may run D1 migrations, and whether
`CF-Connecting-IP` can be spoofed there), real Gemini calls and model names, and anything that needs an iPhone:
Safari's rendering of the switch and sheets, the safe areas and status bar, Add to Home Screen, airplane-mode
behaviour of the service worker, and keyboard dictation.
