# Decision Log: goal, architecture and structure

This document explains what Decision Log is for, how it's built, and where everything lives. For
setting it up, see [README.md](README.md). For how it was built and tested, see
[PROGRESS.md](PROGRESS.md) and [`audit/SUMMARY.md`](audit/SUMMARY.md).

---

## Goal

Get better at making decisions by judging them on **how they were made**, not only on how they
turned out.

Good decisions sometimes end badly and bad ones sometimes end well. If you only look at outcomes, you
learn the wrong lessons. The trap has a name: *resulting*. The fix is to write down your reasoning
**before** you know the result, freeze it, and compare it honestly with what happened later.

## Objectives

1. **Capture before the outcome.** Record the decision, the options, the reasoning, the assumptions,
   what success looks like and a review date, while the result is still unknown.
2. **Make the record tamper-proof.** Once locked, the server timestamps it and the database refuses
   any change, so hindsight can't quietly rewrite what you believed.
3. **Review honestly.** On the review date, write what actually happened and which assumptions held,
   before re-reading the original.
4. **Separate luck from process.** An AI coach places each reviewed decision in a 2x2 grid
   (Earned, Bad Luck, Lucky, Lesson), flags resulting, and distils one rule worth keeping.
5. **Build a personal rulebook.** Every review adds a rule to the Wisdom tab.
6. **Stay private and in your control.** One user, your own Cloudflare account, your own Gemini key.
   Any decision can be marked private so it is never sent to the AI, and the AI can be switched off.
7. **Work like an app on an iPhone** with no App Store, no laptop and no monthly cost: a home-screen
   web app on Cloudflare's free tier that keeps working offline.

### Non-goals

- Multiple users, sharing, or teams.
- A native iOS app.
- Storing anything with a third party other than Cloudflare (storage and hosting) and, only when
  you allow it, Google Gemini (coaching).

---

## The method in the app

| Stage | What you do | What the app guarantees |
|---|---|---|
| **Draft** | Quick Dump (the coach sorts a messy note into fields) or fill in 3 steps: the decision, your thinking, how you'll judge it. "X of 7 done" shows what's missing. | Autosaves; works offline; edits from two devices never silently overwrite each other. |
| **Locked** | Lock it (needs a connection). | Server timestamp; database triggers make the record immutable. |
| **Review** | On the review date (or early), tabs *Original / Reflect / Audit*. Write what happened before re-reading. | The reflection is kept on the phone until you complete it. |
| **Completed** | The coach audits luck vs. process. | Audit, grid placement and rule saved; the reflection is frozen too. |

Sizing a decision uses James Clear's **hat / haircut / tattoo** test: reversible in days, plays out
over months, or permanent. Tattoo-sized decisions get the strongest model when you ask to be challenged.

---

## Architecture

```mermaid
flowchart LR
  subgraph Phone["iPhone (Safari, home-screen app)"]
    UI["Web app<br/>public/ (vanilla ES modules)"]
    SW["Service worker<br/>public/sw.js"]
    LS[("localStorage<br/>unsynced drafts,<br/>reflections, cache")]
    UI --- LS
    UI --- SW
  end
  subgraph CF["Cloudflare (free tier)"]
    Assets["Workers Static Assets<br/>serves public/"]
    Worker["Worker<br/>src/ (TypeScript)<br/>runs /api/* first"]
    D1[("D1 (SQLite)<br/>decisions, sessions,<br/>chats, settings")]
    Worker --- D1
  end
  Gemini["Google Gemini API<br/>(optional, your key)"]
  UI -- "HTTPS, session cookie" --> Worker
  UI -- "app files" --> Assets
  Worker -- "only non-private data,<br/>only if AI is on" --> Gemini
```

### Pieces

- **Web app (`public/`)**: plain HTML, CSS and ES modules with no build step and no framework. Hash
  routing (`#/`, `#/d/<id>`, `#/ask`, `#/wisdom`, `#/settings`), three tabs, bottom sheets instead of
  browser dialogs, and a strict Content Security Policy (no inline scripts or styles).
- **Service worker (`public/sw.js`)**: keeps the app's own files for offline use (network first,
  cached copy after 3.5 s or when offline). It never caches `/api` responses.
- **Worker (`src/`)**: one TypeScript Worker handles every `/api/*` request (`run_worker_first`). It
  does auth, validation, the decision state machine, coaching, chat streaming, export/import and
  settings. Everything else is served as a static file.
- **D1**: Cloudflare's SQLite. Schema and the immutability triggers live in `migrations/`.
- **Gemini**: called from the Worker over REST with the key in a header. There is exactly one door to it
  (`openAi()` in `src/gemini.ts`), which refuses before any network call when the decision is private,
  AI is switched off, or no key is set.

### A request, end to end

```mermaid
sequenceDiagram
  participant P as Phone
  participant W as Worker
  participant D as D1
  participant G as Gemini
  P->>W: POST /api/decisions/:id/lock (cookie, X-Local-Date)
  W->>W: same-origin check, session check
  W->>D: UPDATE status = LOCKED, locked_at = now
  D-->>W: triggers allow DRAFT to LOCKED only
  W-->>P: locked decision
  W-)G: embed the decision (in the background, never for private ones)
  W-)D: store the embedding with its model name
```

### The decision lifecycle

```mermaid
stateDiagram-v2
  [*] --> DRAFT: create
  DRAFT --> LOCKED: lock (all 7 parts, review date in the future)
  LOCKED --> PENDING_REVIEW: review date reached, or "Review it now"
  PENDING_REVIEW --> COMPLETED: complete (reflection + audit)
  DRAFT --> [*]: delete (drafts only)
```

Database triggers (`migrations/0001_init.sql`) enforce this. Status only moves forward one step at
a time. Phase 1 is frozen once it leaves DRAFT, and Phase 2 once the decision is COMPLETED. Only
drafts can be deleted, and private decisions can never hold an embedding. No API path and no import
can get around them.

---

## Data model

| Table | Holds | Notes |
|---|---|---|
| `decisions` | Each decision: status, `phase_1_json`, `phase_2_json`, triage, challenge, audit, wisdom rule, `is_private`, embedding + `embedding_model`, `version` | 10 triggers enforce the lifecycle and privacy. `version` is bumped on every draft save, so stale saves are refused (409 `stale`). |
| `sessions` | SHA-256 of each session token, expiry, last use, passphrase fingerprint | Sessions last 180 days and renew daily; changing the passphrase invalidates them all. |
| `login_attempts` | Per-network and global throttle counters | Counted atomically before the passphrase is checked; old rows are pruned. |
| `chat_threads`, `chat_messages` | Ask conversations | Messages are deleted with their thread. |
| `settings` | AI on/off, default chat model, model overrides | Validated on read and write. |

Migrations: `0001_init.sql` (schema and triggers), `0002_draft_version.sql` (versioned drafts),
`0003_session_passphrase.sql` (passphrase change signs out every device). `npm run deploy` applies
them before deploying.

---

## API

All routes are under `/api`. Every route except health and auth needs the session cookie, and every
state-changing request must come from the app's own origin.

| Area | Routes |
|---|---|
| Health and auth | `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/session` |
| Decisions | `GET /api/decisions`, `POST /api/decisions`, `GET`/`DELETE /api/decisions/:id`, `PUT /api/decisions/:id/draft`, `PUT /api/decisions/:id/privacy`, `POST /api/decisions/:id/lock`, `POST /api/decisions/:id/start-review`, `POST /api/decisions/:id/complete`, `GET /api/wisdom` |
| Coach | `POST /api/decisions/:id/structure` (Quick Dump), `POST …/triage`, `POST …/challenge`, `GET …/related`, `POST …/audit` |
| Ask (chat) | `GET`/`POST /api/chat/threads`, `GET`/`PUT`/`DELETE /api/chat/threads/:id`, `POST /api/chat/threads/:id/messages` (server-sent events) |
| Data | `GET /api/export/page` (paged backup the app assembles), `GET /api/export` (one-shot, for small logs), `POST /api/import` (adds missing items, never overwrites) |
| Settings | `GET`/`PUT /api/settings`, `POST /api/settings/check-gemini` |

---

## Privacy, security and trust

- **Sign-in:** one passphrase of at least 16 characters, stored as a Cloudflare secret. The published
  example passphrases are refused. It's compared in constant time on SHA-256 hashes. The session cookie
  is `HttpOnly`, `Secure`, `SameSite=Strict`, and nothing secret ever goes in a URL.
- **Brute force:** each network gets 10 attempts per 15 minutes. After 100 failures in an hour,
  networks that have already failed are paused, while a network on its first attempt can still sign in,
  so an attacker can't lock the owner out.
- **Cross-site requests:** SameSite cookies plus an `Origin` / `Sec-Fetch-Site` check on every write.
- **Content:** a strict CSP on every page. AI replies are rendered by a small Markdown renderer that
  escapes all HTML first and only links `http(s)` URLs.
- **AI privacy:** private decisions never leave your database, not even for embeddings or chat context.
  "Use Gemini" off means nothing is sent to Google from anywhere. On Google's paid tier, your content
  isn't used to improve their products; the README explains how to enable it.
- **Search engines:** `robots.txt` disallows everything and responses carry `X-Robots-Tag: noindex`.
  Pick a random Worker name too.

## Offline and sync

- Draft edits and reflections are written to `localStorage` on every keystroke, then sent to the server.
- Offline, the app opens from the service worker's cache and shows "saved on this phone only".
- Back online, unsynced drafts are sent with the version they started from. If the draft changed
  somewhere else meanwhile, nothing is overwritten: the app asks which version to keep.
- Locking and completing need a connection, because the server records the official time. If the
  reply to a lock or completion is lost, the app checks whether it went through.

## Performance budget

Cloudflare's free tier allows 10 ms of CPU per request and 50 D1 queries per invocation. Measured on
200 decisions and 1,000 chat messages:

- At most 8 queries per request.
- Related lessons take 2 to 4 ms of CPU. Embeddings are stored as compact Float32, and only the fields
  needed are read.
- The backup downloads in pages of at most 2 to 3 ms each, so it stays flat as the log grows.
- The Markdown renderer is linear even on pathological input, which `scripts/redos-check.mjs` checks.

---

## Repository structure

```text
decision-log/
├── README.md               Setup: browser-only (Option A) or PowerShell (Option B), iPhone checklist
├── ARCHITECTURE.md         This document
├── PROGRESS.md             Build log, task by task, with evidence
├── tasks.json              The 14 build tasks, gates, status and evidence
├── package.json            Scripts: dev, check, test, deploy, db:migrate:local
├── wrangler.jsonc          Worker name, D1 binding, static assets, model names
├── tsconfig.json           Strict TypeScript for src/
├── vitest.config.ts        Tests run inside the Workers runtime with a local D1
├── .dev.vars.example       Local secrets template (copy to .dev.vars, never commit it)
├── .npmrc                  Needed for installs to resolve (see the comment inside)
│
├── src/                    The Worker (TypeScript)
│   ├── index.ts            Entry: /api/* to the router, everything else to static assets
│   ├── router.ts           Route table, auth gate, same-origin check
│   ├── auth.ts             Passphrase, sessions, throttling
│   ├── http.ts             JSON responses, errors, safe body parsing, security headers
│   ├── types.ts            Shared types: statuses, phases, triage, audit
│   ├── db.ts               D1 access, row mapping, compact embedding format
│   ├── decisions.ts        Decision routes, validation, lock rules, the state machine
│   ├── coach.ts            Prompts (versioned), Quick Dump, triage, challenge, related lessons, audit
│   ├── chat.ts             Ask: threads, streamed replies, optional decision history
│   ├── gemini.ts           Gemini client and the single privacy/AI-off gate (openAi)
│   ├── settings.ts         AI switch, default model, model overrides
│   ├── check.ts            "Test Gemini & list models"
│   └── export.ts           Paged export, JSON/Markdown, validated import
│
├── migrations/             D1 schema and triggers (applied in order)
├── public/                 The web app (served as static files)
│   ├── index.html          One page, one module script
│   ├── css/app.css         The ledger design: paper, ink, red margin line; light and warm dark
│   ├── js/main.js          Shell, routing, sign-in, tabs, history and focus handling
│   ├── js/log.js           Log tab and "New decision" (Quick Dump / write it myself)
│   ├── js/decision.js      Draft steps, coach, lock, locked record, review tabs, audit grid
│   ├── js/ask.js           Ask tab: chat with streaming
│   ├── js/wisdom.js        Wisdom tab and Settings (coach, models, backup, restore, sign out)
│   ├── js/store.js         On-phone storage and draft sync
│   ├── js/api.js           API client (sends X-Local-Date)
│   ├── js/markdown.js      Safe Markdown renderer
│   ├── js/util.js          Dates, sheets, toasts, icons, shared lock rules
│   ├── sw.js               Service worker
│   ├── _headers            CSP and security headers for static files
│   └── manifest.webmanifest, robots.txt, icons
│
├── test/                   Vitest suites (135 tests): auth, throttling, security, decisions,
│                           versioned drafts, coach, chat, export/import, Gemini client, performance
├── scripts/
│   ├── dev-fresh.sh        Clean local server + fake Gemini (several can run side by side)
│   ├── fake-gemini.mjs     Local stand-in for the Gemini API
│   ├── ui_check.py         Playwright: full flow at 390x844, light + dark, offline, conflicts
│   ├── viewport_check.py   Every screen at 375, 390, 430 and 1280 px, light + dark
│   ├── redos-check.mjs     Pathological-input timing for the Markdown renderer
│   └── check-gemini.mjs    Check your Gemini key and model names from a terminal
│
└── audit/                  Pre-deploy QA, red-team, performance and design audit
    ├── SUMMARY.md          Scorecard, fixes, measurements, deferred items
    ├── findings.json       All 117 findings with status, fix commit and regression test
    ├── BRIEF.md            What the six auditors were told
    ├── security.md, chaos.md, perf.md, ux.md, design.md, release.md
    └── <agent>/            Each auditor's reproduction scripts (screenshots aren't committed)
```

---

## Quality gates

Everything below runs locally with no Cloudflare account and no Gemini key. `scripts/dev-fresh.sh`
starts a local D1 and the fake Gemini.

| Check | Command | Covers |
|---|---|---|
| Types, tests, ReDoS | `npm run check` | Strict TypeScript for the app and tests, 135 Vitest tests in the Workers runtime, the regex timing check |
| Full flow in a browser | `python3 scripts/ui_check.py` | Create, lock, review and complete; offline drafts and reflections; two-device conflict; double taps; zero console errors, failed requests, CSP violations, overflow, small targets and contrast failures |
| Every screen, every size | `python3 scripts/viewport_check.py` | 80 screens: 4 sizes x 2 themes, layout and accessibility checks |
| Bundle | `npx wrangler deploy --dry-run` | Builds and binds D1 and assets |

## Key decisions and trade-offs

- **Web app instead of native iOS:** no Apple developer account, certificates or laptop needed.
  Installing from Safari's Share menu gives a full-screen app.
- **Cloudflare Worker + D1 instead of a server you run:** free, always on, no machine to maintain.
- **No front-end framework or build step:** fewer moving parts, about 41 KB gzipped, and easy to read
  and change.
- **Server-authoritative locking:** a lock needs a connection so its timestamp can be trusted. Drafts
  and reflections work offline.
- **Triggers, not just code, guard immutability:** even a bug in the Worker can't unlock a record.
- **One Gemini gate:** privacy rules live in one function, with tests proving private decisions and "AI
  off" make zero calls.
- **Versioned drafts instead of last-write-wins:** a phone that was offline can't erase newer edits.
