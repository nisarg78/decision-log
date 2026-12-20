# Audit brief (read this first)

You are one of six independent auditors of **Decision Log v2**, a personal decision journal that runs as
a Cloudflare Worker + Workers Static Assets + D1, with Google Gemini as an optional coach. It is used by
one person on an iPhone (home-screen web app). The repo is `/home/claude/v2/decision-log`.

## What the app does
- **Phase 1 (draft → locked):** record a decision before the outcome is known (statement, options +
  chosen, reasoning, assumptions, success criteria, downside check, review date). Locking is done by the
  server (authoritative timestamp) and is **immutable at the database level** (triggers in
  `migrations/0001_init.sql`). Only drafts can be deleted. This is intended.
- **Phase 2 (review → completed):** on the review date (or "Review it now"), write what happened
  (reflection is kept on the phone in localStorage until "Complete"). Completing runs an AI audit that
  places the decision in a 2×2 grid (Earned / Bad Luck / Lucky / Lesson) and extracts a wisdom rule.
- **Ask:** general chat with Gemini (streamed via SSE); "Use my decisions" adds non-private history.
- **Privacy:** per-decision "Keep private" (never sent to Gemini, not even embeddings) and a global
  "Use Gemini" off switch. The single gate is `openAi()` in `src/gemini.ts`.
- **Offline:** service worker (`public/sw.js`, network-first app shell, never caches `/api`), drafts and
  reflections in localStorage (`public/js/store.js`), sync on reconnect; lock/complete blocked offline.

## Code map
- `src/index.ts` entry; `src/router.ts` routes + auth gate + same-origin check; `src/auth.ts` passphrase
  (SHA-256 + timingSafeEqual), sessions, throttling; `src/decisions.ts` + `src/db.ts` decisions/state
  machine; `src/coach.ts` prompts, Quick Dump, triage, challenge, related, audit; `src/chat.ts` Ask;
  `src/export.ts` export/import; `src/settings.ts`; `src/gemini.ts` client; `src/check.ts` check-gemini;
  `src/http.ts` helpers.
- `public/` vanilla ES modules, no build: `js/main.js` shell/router, `log.js`, `decision.js`, `ask.js`,
  `wisdom.js` (wisdom + settings), `markdown.js`, `store.js`, `api.js`, `util.js`; `css/app.css`;
  `_headers` (CSP etc. for static files); `sw.js`; `manifest.webmanifest`.
- `test/` Vitest in the Workers runtime (`@cloudflare/vitest-plugin`) with a fake Gemini that intercepts
  fetch (`test/fake-gemini.ts`); helpers in `test/helpers.ts`.
- `scripts/`: `dev-fresh.sh` (clean local server + fake Gemini), `fake-gemini.mjs`, `ui_check.py`
  (Playwright flow + audits), `check-gemini.mjs`.
- `README.md`, `tasks.json`, `PROGRESS.md` describe how it was built.

## Environment facts
- Linux, **2 CPU cores shared with the other auditors**, ~7 GB RAM. Be patient; use generous timeouts.
- Node 22, wrangler 4, Vitest 4.1, Python Playwright 1.63 with Chrome at `/usr/bin/google-chrome`
  (`p.chromium.launch(executable_path="/usr/bin/google-chrome")`). Pillow is installed.
- Network: npm and pip registries work; most other sites are blocked (proxy messages about
  `workers.cloudflare.com`, `accounts.google.com`, `sparrow.cloudflare.com` are harmless noise).
  Set `WRANGLER_SEND_METRICS=false`. There is no real Gemini key and no Cloudflare account here.
- **Your own local server:** `DEV_PORT=<yours> FAKE_PORT=<yours> ./scripts/dev-fresh.sh` gives an empty DB
  + fake Gemini; stop it with `DEV_PORT=<yours> ./scripts/dev-fresh.sh stop`. Local passphrase: the
  `APP_PASSPHRASE` value in `.dev.vars` (`use-a-long-random-passphrase-here`). Its D1 file lives under
  `/tmp/dl-state-<DEV_PORT>`; you can query it with
  `npx wrangler d1 execute DB --local --persist-to /tmp/dl-state-<DEV_PORT> --command "..."`.
- `scripts/ui_check.py --base http://127.0.0.1:<DEV_PORT> --out /tmp/<agent>/ui` runs the full flow
  (it expects an **empty** DB for its first scheme, so run dev-fresh first).
- The session cookie is `Secure`; Playwright's `context.request` won't send it over http, so call the API
  from the page (`page.evaluate("async (p) => (await fetch(p)).json()", path)`) or with curl + the cookie.
- Mutating API requests need a matching `Origin` header (same-origin check), e.g.
  `-H "Origin: http://127.0.0.1:<DEV_PORT>"`.
- The strict CSP blocks string eval, so Playwright's `wait_for_function("...")` with a string fails;
  use locators or `page.evaluate` with a function. Use `bypass_csp=True` on a context only for
  tooling injection (e.g. axe-core), never when testing CSP itself.
- Official tests: `npx vitest run test/` (the `test/` filter keeps other auditors' scratch tests out).
  Your own scratch tests: put them in `audit/<agent>/` and run `npx vitest run audit/<agent>`.
  `npx tsc --noEmit` type-checks `src/`.

## Rules (strict)
1. **Read-only on the app.** Do not edit anything in `src/`, `public/`, `migrations/`, `test/`,
   `scripts/`, config files, or `README.md`. Write only `audit/<agent>.md` and scratch files under
   `audit/<agent>/` or `/tmp/<agent>/`. Do not touch other auditors' files.
2. No state-changing git commands (no commit, checkout, stash, reset). `git log`/`git diff`/`git show` are fine.
3. Use only your assigned ports. Stop only processes you started. Stop your server when you finish.
4. Every finding must be **verified with evidence** (command + output, test file + result, or
   screenshot path). No speculative findings. If you can't reproduce it, list it under "Not confirmed".
5. Don't re-report intended behaviour listed above as a bug (but do report if the implementation of it
   is flawed).
6. Also list what you checked that **held up** (short "Passed checks" section). That is evidence too.

## Report format: `audit/<agent>.md`
- Short intro: what you ran (tools, skills, scripts), anything you couldn't run and why.
- Findings, most severe first. Severity: **P0** = bug / security hole / data loss / broken flow;
  **P1** = real UX friction, visual polish problem, or performance risk; **P2** = nice-to-have.
- Each finding: `id` (prefix per agent: SEC-, CHAOS-, PERF-, UX-, DES-, REL- plus a number), `severity`,
  `title`, `file:line`, `repro_steps` (exact commands or steps; screenshot path if visual),
  `suggested_fix`, `evidence`.
- End the file with a fenced ```json block holding an array of all findings with exactly these keys:
  `id, severity, title, file, line, repro_steps, suggested_fix, evidence`.
- Your final message back should be 10 lines or fewer: counts by severity, the top 3 findings, and the path.
