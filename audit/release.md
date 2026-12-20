# Release verifier audit (REL), Decision Log v2

**What I ran.** The `agentic-council:pattern-analysis` method (structure, naming, data fetching, state, error handling and type patterns, inventoried below) and the `agentic-council:testing-strategy` method (infrastructure audit, route to test map, pyramid, mutation proof of weak tests). Tools: tsc 7.1.2 (also with `--noUnusedLocals --noUnusedParameters`, and `checkJs` over public/js), Vitest 4.1.12 in workerd, wrangler 4.176.0 (`deploy --dry-run`, `types --check`, `d1 migrations apply --local`, `dev`), npm ci/install in clean copies, Python Playwright + Chrome against my own server (8703/8713, stopped afterwards), and scripts saved in `audit/release/scripts/`: `unused_exports.py`, `unused_css.py`, `route_map.py`, `mutate.sh`, `import_crash.py`, `progress_diverge.py`. All mutation testing ran in a copy at `/tmp/release/mut` (installed without `.npmrc`); the real repo was not modified (`git status` shows only audit/ folders and another auditor's `big.json`). Scratch tests: `audit/release/chat-job.test.ts`, `audit/release/import-shape.test.ts` (both green; they document current behaviour).

**Could not run.** Wrangler under Node 20 (sandbox blocked downloading another Node), a real deploy, a real Gemini key, the Cloudflare/GitHub dashboards, and the zip. I did not re-run `scripts/ui_check.py` (the UX/design auditors own it).

## Official checks
| Check | Result |
|---|---|
| `npx tsc --noEmit` | exit 0, 0 errors |
| `npx tsc --noEmit -p test` | exit 0, 0 errors |
| `npx vitest run test/` | 9 files, 91/91 passed (8.7 s) |
| `npx wrangler deploy --dry-run` | exit 0, 82.91 KiB / gzip 23.43 KiB, bindings DB, ASSETS, 5 model vars |
| `npx wrangler types --check` | "Types at worker-configuration.d.ts are up to date." |
| `npm run db:migrate:local` (copy) | 0001_init.sql applied, 23 commands |
| `npm run dev -- --port 8703` (copy) | /api/health `{"ok":true,"version":"2.0.0","database":true}`, `/` 200, login 200 |
| `node scripts/check-gemini.mjs`, no key | exit 2, "No GEMINI_API_KEY. Set it in your shell or in .dev.vars (see the README)." |
| same, against my fake Gemini | all OK, exit 0; a bad `GEMINI_MODEL_FAST` prints FAIL and "not offered to this key" |
| `npm ci` with `.npmrc` / without | 0 / EUSAGE lockfile mismatch (REL-007) |
| `npm run deploy` | not runnable (no account); script order verified: remote migrations, then deploy |

## Mutation results (copy only)
| Mutant | Change | Result |
|---|---|---|
| M1 | drop `x-goog-api-key` header (gemini.ts:32) | **survives**, 91/91 |
| M2 | status filter without upper-casing (decisions.ts:167) | **survives** |
| M3 | un-private becomes a no-op (db.ts:144) | **survives** |
| M4 | no session renewal (auth.ts:157) | **survives** |
| M5 | 405 becomes 404 (router.ts:66) | **survives** |
| M6 | check-gemini always "listed" (check.ts:39) | killed (1 failure), as PROGRESS.md claims |
| M7 | no ``` fence strip (gemini.ts:161) | survives, but equivalent (fallback parses) |
| M8 | audit quadrant not normalised (coach.ts:208) | **survives** |

## Findings (most severe first)
### REL-001 (P1): Ask: if saving the streamed reply fails, the SSE stream never closes and the job rejects unhandled
- **file:line:** `src/chat.ts:187`
- **repro_steps:** npx vitest run audit/release  (audit/release/chat-job.test.ts: start a streamed reply, DELETE the thread mid-stream, then read the rest of the stream with a 3 s timeout)
- **suggested_fix:** Wrap the whole job body in try/catch/finally: on a save failure send sse('error', {error: 'The reply could not be saved.'}) and always writer.close() in finally; log the error. Add the repro as a real test in test/chat.test.ts (expect an error event and a closed stream).
- **evidence:** Uncaught (in promise) D1_ERROR: FOREIGN KEY constraint failed at src/chat.ts:202 (the env.DB.batch that saves the reply). Stream result: {"outcome":"still open after 3s"}, only delta events, no done/error event. In the app (public/js/ask.js:91-116) `sending` stays true, so the composer stays disabled until a reload. The repro is kept green on purpose and documents the current behaviour.

### REL-002 (P1): Import stores audit/triage/challenge/category without checking their shape; an audit without key_lessons crashes the Audit screen
- **file:line:** `src/export.ts:196`
- **repro_steps:** 1) npx vitest run audit/release/import-shape (server side). 2) DEV_PORT=8703 FAKE_PORT=8713 ./scripts/dev-fresh.sh; python3 -I audit/release/scripts/import_crash.py (imports a COMPLETED decision whose audit is {wisdom_rule, quadrant, resulting_flag} and opens #/d/<id>/audit).
- **suggested_fix:** In validateDecision run imported AI fields through the same normalisers the coach uses (parseAudit, parseTriage, parseChallenge, normalizeCategory) and drop them when they fail, instead of spreading `d as unknown as ExportedDecision`. Defensively render `(a.key_lessons ?? [])` in public/js/decision.js:699. Add an import test with a malformed audit.
- **evidence:** Scratch test output: imported 1, skipped [], stored audit {"wisdom_rule":...} (no key_lessons), triage 42, category "not-a-category", wisdom_category "7.0". Browser: page title "Something went wrong", body "Cannot read properties of undefined (reading 'length')" (public/js/decision.js:699). Screenshot audit/release/import-audit-crash.png. Bound fields: src/export.ts:231, 236-237, 273.

### REL-003 (P1): README says Node.js 20 or newer, but the locked wrangler refuses to run below Node 22.19
- **file:line:** `README.md:19`
- **repro_steps:** grep -n MIN_NODE_VERSION node_modules/wrangler/bin/wrangler.js; node -e "const l=require('./package-lock.json');console.log(l.packages['node_modules/wrangler'].engines, l.packages['node_modules/miniflare'].engines)"
- **suggested_fix:** Change README.md:19 to 'Node.js 22.19 or newer (the current LTS)', add "engines": {"node": ">=22.19"} to package.json so npm warns early.
- **evidence:** node_modules/wrangler/bin/wrangler.js:7 `const MIN_NODE_VERSION = "22.19.0"` and line 34 prints 'Wrangler requires at least Node.js v22.19.0'. Lockfile engines: wrangler 4.176.0 node >=22.19.0, miniflare >=22.19.0, undici >=22.19.0. Option B step 1 (`npx wrangler login`) would stop on Node 20/22.0-22.18. (Running under Node 20 was blocked in this sandbox, so this is from the version check, not a live run.)

### REL-004 (P1): Three different 'X of 7 done' calculations disagree: the Log says 7 of 7 while the draft says 5 of 7; the server's lock_progress is never used
- **file:line:** `public/js/log.js:7`
- **repro_steps:** DEV_PORT=8703 FAKE_PORT=8713 ./scripts/dev-fresh.sh; python3 -I audit/release/scripts/progress_diverge.py (a draft whose chosen option isn't in its options and whose review date is in the past).
- **suggested_fix:** Keep one rule. Either make the server's lockProgress match lockProblems (chosen in options, review date in the future) and render d.lock_progress in log.js, or share one checks() module between log.js and decision.js and delete lock_progress from the API. Add a unit test that lockProgress == 7 implies lockProblems is empty.
- **evidence:** Output: server lock_progress {done: 7, total: 7}; Log list 'Progress check | Draft | 7 of 7 done'; draft screen '5 of 7 done'. Screenshots audit/release/progress-log.png, progress-draft.png. Implementations: src/decisions.ts:97 (lockProgress, no 'chosen in options' or 'future date' check), public/js/log.js:7-20 (same gaps), public/js/decision.js:86-97 (checks both). grep: lock_progress appears in no file under public/.

### REL-005 (P1): Weak test: 'sends ... with the key in a header' never checks the header; removing the API key header passes all 91 tests
- **file:line:** `test/gemini.test.ts:44`
- **repro_steps:** audit/release/scripts/mutate.sh M1 src/gemini.ts 'headers: { "x-goog-api-key": this.apiKey, ...(' 'headers: { ...('  (runs on the copy in /tmp/release/mut)
- **suggested_fix:** Record request headers in test/fake-gemini.ts (calls.push({..., headers: new Headers(init?.headers)})) and assert headers.get('x-goog-api-key') === 'test-key' in that test, plus in 'keeps the key out of the URL'.
- **evidence:** Mutant M1 (src/gemini.ts:32 header removed): 'Test Files 9 passed (9), Tests 91 passed (91)'. Every real Gemini call would then be unauthenticated with no test failing.

### REL-006 (P1): Weak test: session renewal ('renewed daily on use') is untested; disabling it passes all tests
- **file:line:** `test/auth.test.ts:98`
- **repro_steps:** audit/release/scripts/mutate.sh M4 src/auth.ts 'if (now - row.last_seen > DAY_MS) {' 'if (false) {'
- **suggested_fix:** Add a test: sign in, set sessions.last_seen and expires_at to 2 days ago / 1 day ahead via env.DB, call /api/auth/session, assert expires_at moved to ~now+180 days and last_seen updated.
- **evidence:** Mutant M4 (src/auth.ts:157): 91/91 pass. PROGRESS.md:14 claims 'renewed daily on use' and README.md:101 promises staying signed in; a regression would sign the phone out 180 days after the first sign-in with no test failing.

### REL-007 (P1): .npmrc legacy-peer-deps is load-bearing for a different reason than its comment says; npm ci fails without it
- **file:line:** `.npmrc:1`
- **repro_steps:** mkdir /tmp/release/ci-noflag; cp package.json package-lock.json there; npm ci  -> EUSAGE. Then in another copy without .npmrc: npm install (no ERESOLVE), npm ci, npx tsc --noEmit, npx tsc --noEmit -p test, npx vitest run test/ (copy at /tmp/release/mut).
- **suggested_fix:** Delete .npmrc, regenerate package-lock.json with plain `npm install`, commit both. Fix PROGRESS.md:77. If kept, correct the comment: the real conflict is @types/node@18 (from the `cloudflare` package) against vitest/vite's optional @types/node peer, not the test plugin's vitest range.
- **evidence:** Without .npmrc: `npm ci` -> 'Invalid: lock file's @types/node@18.19.130 does not satisfy @types/node@26.6.12 ... Missing: undici-types@5.26.5'. @cloudflare/vitest-plugin 1.13.0 peer is `vitest ^4.1.0 || ^5.0.0` and vitest is 4.1.12, so the comment's reason does not hold. Without the flag, `npm install` resolves with 0 ERESOLVE, then `npm ci` exits 0, tsc (src + test) clean and Vitest 91/91. Because the lockfile was generated with the flag, any install that loses the dotfile fails (see Not confirmed: Option A upload path).

### REL-008 (P2): Weak tests: the status filter test is vacuous and making a decision non-private is never tested
- **file:line:** `test/decisions.test.ts:192`
- **repro_steps:** 1) npx vitest run test/decisions.test.ts -t 'filters the list by status' (passes alone on an empty DB). 2) audit/release/scripts/mutate.sh M2 src/decisions.ts 'status = upper as Status;' 'status = raw as Status;'. 3) audit/release/scripts/mutate.sh M3 src/db.ts '"UPDATE decisions SET is_private = 0, updated_at = ?2 WHERE id = ?1"' '"UPDATE decisions SET updated_at = ?2 WHERE id = ?1"'
- **suggested_fix:** Filter test: create one LOCKED and one DRAFT in the test itself, assert length >= 1 and that the DRAFT is absent. Privacy test: after is_private:true, PUT is_private:false and assert is_private === false. Note `?status=` is not used by public/js at all; consider deleting it instead.
- **evidence:** Isolated run: 'Tests 1 passed | 10 skipped' with zero LOCKED rows (`[].every(...)` is true). M2 (filter returns []): 91/91 pass. M3 (un-private becomes a no-op): 91/91 pass. grep 'status=' public/ finds nothing.

### REL-009 (P2): `npm run check` doesn't type-check the tests, and `npm test` runs every *.test.ts in the repo
- **file:line:** `package.json:11`
- **repro_steps:** In /tmp/release/mut append `export const typeErrorProbe: number = "not a number";` to test/helpers.ts; npm run check -> exit 0; npx tsc --noEmit -p test -> TS2322. `npx vitest list --filesOnly` in the repo lists audit/perf and audit/release files.
- **suggested_fix:** "typecheck": "tsc --noEmit && tsc --noEmit -p test"; add `include: ["test/**/*.test.ts"]` to the test block of vitest.config.ts.
- **evidence:** npm run check exit 0 with 'Tests 91 passed'; tsc -p test: 'test/helpers.ts(44,14): error TS2322'. README.md:146 describes `npm run check` as 'TypeScript + Vitest'. vitest list shows audit/perf/querycount.test.ts and audit/release/*.test.ts.

### REL-010 (P2): README Option A fallback (run the SQL in the D1 Console, deploy with `npx wrangler deploy`) breaks every future migration
- **file:line:** `README.md:60`
- **repro_steps:** npx wrangler d1 execute DB --local --persist-to /tmp/release/console-path --file migrations/0001_init.sql; npx wrangler d1 migrations apply DB --local --persist-to /tmp/release/console-path
- **suggested_fix:** Tell the user to grant the build token D1 Edit instead, or to run `npx wrangler d1 migrations apply DB --remote` once from a terminal. If the Console path stays, say plainly that future migrations must also be pasted by hand, and fix README.md:68.
- **evidence:** Second command: 'ERROR table decisions already exists at offset 610: SQLITE_ERROR'. The Console path doesn't record d1_migrations, and README.md:68 ('Cloudflare deploys again, applying any new database migrations first') is false once the deploy command is `npx wrangler deploy`.

### REL-011 (P2): README quotes and claims that don't match the app
- **file:line:** `README.md:137`
- **repro_steps:** grep -n "offered to your key" README.md public/js/wisdom.js; grep -n "refuses to start" README.md; grep -n not_configured src/auth.ts
- **suggested_fix:** README.md:137 quote the real text "isn't offered to your key". README.md:38 say 'sign-in is refused' (the Worker runs; login answers 503). Option B step 5: mention that `migrations apply --remote` asks to confirm (y).
- **evidence:** README.md:137 "Not offered to your key" vs public/js/wisdom.js:173 "isn't offered to your key. Pick one from the list below." README.md:38 'The app refuses to start with anything shorter' vs src/auth.ts:102-107 (only POST /api/auth/login returns 503 not_configured; health and static files work). `wrangler d1 migrations apply` printed '? About to apply 1 migration(s) ... continue?'. Every other UI label, number and message checked matched (see Passed checks).

### REL-012 (P2): Dead CSS: .step-no, .date-row and .kv are never produced by any markup
- **file:line:** `public/css/app.css:145`
- **repro_steps:** python3 -I audit/release/scripts/unused_css.py /home/claude/v2/decision-log
- **suggested_fix:** Delete app.css:145, 175-176, 296-298.
- **evidence:** Script: 97 class selectors parsed; only .step-no, .date-row, .kv have no matching token in public/js/*.js or index.html (.impact-hat/-haircut/-tattoo are produced by `impact-${type}` in util.js). grep finds no other use; all three arrived unused in 0bd3f7d.

### REL-013 (P2): A Python bytecode file is committed and .gitignore doesn't cover __pycache__
- **file:line:** `.gitignore:1`
- **repro_steps:** git ls-files scripts/__pycache__; git check-ignore -v scripts/__pycache__/x.pyc (exit 1)
- **suggested_fix:** git rm --cached scripts/__pycache__/ui_check.cpython-313.pyc; add `__pycache__/` and `*.pyc` to .gitignore.
- **evidence:** git ls-files lists scripts/__pycache__/ui_check.cpython-313.pyc (added in 0bd3f7d); check-ignore exit 1.

### REL-014 (P2): Unused devDependency @cloudflare/workers-types (types come from worker-configuration.d.ts)
- **file:line:** `package.json:17`
- **repro_steps:** In /tmp/release/mut: mv node_modules/@cloudflare/workers-types aside; npx tsc --noEmit && npx tsc --noEmit -p test
- **suggested_fix:** Remove it from devDependencies (wrangler types already generates runtime types).
- **evidence:** 'TSC OK without workers-types'. The only reference in the repo is package.json:17.

### REL-015 (P2): Order-dependent tests, and global settings toggled without try/finally
- **file:line:** `test/coach.test.ts:235`
- **repro_steps:** npx vitest run test/coach.test.ts -t "keyword matching only"
- **suggested_fix:** Seed the needed completed decision inside the test. Restore ai_enabled/model_overrides in afterEach (or try/finally) in coach.test.ts:148-158, chat.test.ts:179-186, check.test.ts:45-67, gemini.test.ts:30-33, so one failure doesn't cascade.
- **evidence:** Run alone: "expected 'none yet: complete a few reviews first' to contain 'private'" (1 failed). It passes only after earlier tests leave completed decisions behind. decisions.test.ts 'filters the list by status' also relies on earlier rows (REL-008).

### REL-016 (P2): Coverage gaps: 405 path, AI-output normalisation, markdown.js and all front-end JS have no tests
- **file:line:** `src/coach.ts:208`
- **repro_steps:** audit/release/scripts/mutate.sh M5 src/router.ts 'if (pathMatched) throw' 'if (false) throw'; mutate.sh M8 src/coach.ts 'quadrant: pick(o.quadrant, ["earned_win", "dumb_luck", "bad_break", "deserved_loss", "mixed"], "mixed"),' 'quadrant: s(o.quadrant),'; python3 -I audit/release/scripts/route_map.py .
- **suggested_fix:** Add pure unit tests for parseTriage/parseChallenge/parseAudit/cosine/extractText (exported but only exercised through the fake's happy path), a 405 test, 409 tests for structure/triage/challenge on non-drafts and audit on non-completed, export ?format=xml -> 400, check-gemini list failure (listed:null). Add a node-run unit test for public/js/markdown.js (escaping, javascript: links) and the progress rule.
- **evidence:** M5 (405 becomes 404): 91/91 pass. M8 (audit quadrant no longer normalised): 91/91 pass. route_map.py: all 30 routes are called by at least one test, but no test asserts status 405 or 409 on the coach routes. No test imports anything from public/. (M7, removing the ``` fence strip in parseJsonText, also survives but is an equivalent mutant: the {...} fallback still parses.)

### REL-017 (P2): Pattern drift: redundant/unsafe casts, a swallowed error, duplicated ID regex and enums, inconsistent responses
- **file:line:** `src/check.ts:28`
- **repro_steps:** Read the listed lines; grep -n '[0-9a-fA-F-]{36}' src/*.ts public/js/*.js
- **suggested_fix:** Drop `as Models` (ai.models is already Models). Log non-ApiError failures in chat.ts:196 (console.error) before mapping them to a friendly message. Rename export.ts mdEscape to normaliseNewlines or make it escape '#', '*', newlines in headings. Export one ID pattern and one TIERS/IMPACTS list from types.ts. Return withProgress() from coach routes or drop lock_progress (REL-004). Use SECURITY_HEADERS for the 204 in decisions.ts:202 like chat.ts:121.
- **evidence:** src/check.ts:28 `ai.models as Models` (gemini.ts:23 declares `readonly models: Models`). src/chat.ts:196 discards non-ApiError errors without logging. src/export.ts:88 mdEscape only replaces CRLF. The ID regex appears 5 times (chat.ts:223, coach.ts:435, decisions.ts:267, export.ts:175, main.js:101-102). Coach routes return the bare decision (coach.ts:408, 421, 432) while decision routes add lock_progress. decisions.ts:202 hand-builds 204 headers without nosniff/Referrer-Policy. stale history comments at decisions.ts:233-236 ('added in Task 6'). No `any` in src/, no debug code, tsc --noUnusedLocals --noUnusedParameters is clean for src and (checkJs) public/js.

### REL-018 (P2): tasks.json/PROGRESS.md claim more than the tests prove (test counts are accurate)
- **file:line:** `tasks.json:1`
- **repro_steps:** Per commit: git show <c>:test/<file> | grep -c it( ; compare with the Gate/Task evidence. Mutants M4, M8 above.
- **suggested_fix:** Reword Task 6 evidence ('outputs validated/normalized') to what is tested, or add the parse* unit tests. PROGRESS.md:14 'renewed daily on use': add the REL-006 test. PROGRESS.md:77 '.npmrc ... test plugin's peer range': correct per REL-007.
- **evidence:** Test counts match git exactly: 1762790=13, c7f3cbb=27, d0c33d0=38, 910fa9c=47, e887f07=63, ff0e246=76, 1b2312b=86, 0bd3f7d=86, 3d96018=91, HEAD=91 (tasks.json Tasks 2-8 and Gates A-D). Task 14's 'forcing listed=true fails a test' is true (mutant M6 fails 'flags an active model id'). Not backed: Task 6 acceptance 'outputs validated/normalized' (M8 survives), PROGRESS.md:14 renewal (M4 survives), PROGRESS.md:77 rationale (REL-007).


## Not confirmed
- **Option A may drop `.npmrc`.** README.md:46 says to drag in "everything from inside the folder" via GitHub's web upload. On macOS, Finder hides dotfiles, so `.npmrc` (and `.gitignore`) are easy to leave out. If Workers Builds then runs `npm ci`, it would fail as in REL-007. I could not test GitHub's uploader or Workers Builds' install step here.
- I could not check the Cloudflare dashboard labels in README.md:48, 55, 62 ("Storage & databases → D1", "Import a repository", "Variables and Secrets"), the Gemini model ids in wrangler.jsonc, or the free-tier numbers in README.md:123 (they match Cloudflare's published limits as far as I know) without network access.
- `npm ls` reports extraneous `@emnapi/runtime`, `@img/sharp-wasm32` and `tslib`, even straight after `npm ci`. This looks like an npm quirk with optional wasm dependencies. Nothing broke.
- `lock()` in public/js/decision.js:461 calls itself again on an offline error. While `navigator.onLine` is still true, this shows the confirm sheet again. I didn't reproduce it.

## Passed checks
- tsconfig is strict (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`). src has no `any`, no debug `console.log`, no TODO/FIXME, and no unused locals or parameters. public/js has no unused locals or imports (checkJs + noUnusedLocals).
- worker-configuration.d.ts is fresh. The compatibility date (2026-12-01) matches its runtime header. The `wrangler.jsonc` comments are accurate. The placeholder `PASTE-YOUR-D1-DATABASE-ID-HERE` is documented in README steps A3 and B3.
- package.json and package-lock.json are in sync (`npm ci` with `.npmrc` exits 0, 134 packages). All six scripts work as named; `deploy` was only checked by order and dry-run.
- No fire-and-forget fetch is left without handling in public/js. Every `api.*` call is awaited in try/catch or has `.catch`, and `pushToServer()`/`syncDrafts()` catch internally. The after-lock embedding uses `waitUntil(...catch)`.
- Every one of the 30 API routes has at least one test (route_map.py). Test counts in tasks.json and PROGRESS.md match git history at every gate.
- README matches the code verbatim for: "Test Gemini & list models" (wisdom.js:91), "Save coach settings" (:96), "Download backup (JSON)" (:103), "Restore from a backup…" (:106), "Keep private" (log.js:117, decision.js:297), "Use Gemini" (wisdom.js:73), "Use my decisions" (ask.js:42), "Quick Dump" / "Turn into a draft" (log.js:98, 122), "Delete draft" (decision.js:302), "7 of 7 done" (decision.js:179), tabs Log/Ask/Wisdom (main.js:35-37), sections Ready to review/Drafts/Locked/Reviewed (log.js:84-87), Fast/Balanced/Deep (ask.js:9), the APP_PASSPHRASE error text (auth.ts:106), "Too many wrong passphrases" (auth.ts:118), 16 characters (auth.ts:24), 180 days (auth.ts:15, main.js:75), 15 minutes (auth.ts:19-20), tattoo → Deep model on challenge (coach.ts:418), cookie flags (auth.ts:87), the dev ports 8787/8788 (dev-fresh.sh:13-14), ui_check 390x844 light+dark (ui_check.py:230, 473), and the dry-run size in PROGRESS.md:82.
- The markdown renderer escapes HTML before formatting and only links http(s) (markdown.js:6-19). It is untested, though (REL-016).

## Pattern inventory (pattern-analysis)
| Category | Pattern | Example | Status |
|---|---|---|---|
| File naming | one lowercase word per module; tests `<module>.test.ts` | src/coach.ts, test/coach.test.ts | Standard |
| Routing | per-module `Route[]` arrays with regex + `open` flag, merged in router.ts | decisions.ts:269 | Standard; the ID regex is copied 5x (REL-017) |
| Errors (server) | throw `ApiError(status, code, msg)`, one `errorResponse` | http.ts:20-37 | Standard; chat.ts:196 swallows non-ApiError (REL-017) |
| Responses | `json()` + SECURITY_HEADERS | http.ts:13 | Drift: decisions.ts:202 hand-made 204 |
| Data access | thin db.ts functions + `guard()` that maps trigger aborts to 409 | db.ts:13 | Standard; chat/export use raw SQL inline |
| Validation | `cleanPhase1/2` for user input; `parse*` for AI output | decisions.ts:229, coach.ts:171 | Gap: import skips parse* (REL-002) |
| Front-end state | module-level `app`, localStorage `store`, hash router, render functions | main.js:57, store.js:28 | Standard; duplicated progress rules (REL-004) |
| Front-end data | `api.get/post/put/del` wrapper, `ApiError.offline` | api.js:40 | Standard |
| Types | interfaces in types.ts; untyped JS front-end | types.ts | JS has no type check (checkJs shows ~260 implicit-any diagnostics) |

## Test pyramid (testing-strategy)
| Layer | Count | Notes |
|---|---|---|
| Unit (pure functions) | ~4 (parseStructure, keywordSimilarity, retryAfterMs, historyContext) | parseTriage/Challenge/Audit, cosine, extract*, markdown.js and progress rules untested |
| Integration (HTTP → Worker → D1, fake Gemini) | ~87 | Strong on lifecycle, triggers, privacy zero-call guarantees, import idempotence |
| E2E | scripts/ui_check.py (Playwright, not in `npm run check`) | No markdown injection or import-shape scenarios |
Quality gate gaps: `npm run check` skips test type-checking (REL-009). There is no CI config in the repo.

```json
[
  {
    "id": "REL-001",
    "severity": "P1",
    "title": "Ask: if saving the streamed reply fails, the SSE stream never closes and the job rejects unhandled",
    "file": "src/chat.ts",
    "line": 187,
    "repro_steps": "npx vitest run audit/release  (audit/release/chat-job.test.ts: start a streamed reply, DELETE the thread mid-stream, then read the rest of the stream with a 3 s timeout)",
    "suggested_fix": "Wrap the whole job body in try/catch/finally: on a save failure send sse('error', {error: 'The reply could not be saved.'}) and always writer.close() in finally; log the error. Add the repro as a real test in test/chat.test.ts (expect an error event and a closed stream).",
    "evidence": "Uncaught (in promise) D1_ERROR: FOREIGN KEY constraint failed at src/chat.ts:202 (the env.DB.batch that saves the reply). Stream result: {\"outcome\":\"still open after 3s\"}, only delta events, no done/error event. In the app (public/js/ask.js:91-116) `sending` stays true, so the composer stays disabled until a reload. The repro is kept green on purpose and documents the current behaviour."
  },
  {
    "id": "REL-002",
    "severity": "P1",
    "title": "Import stores audit/triage/challenge/category without checking their shape; an audit without key_lessons crashes the Audit screen",
    "file": "src/export.ts",
    "line": 196,
    "repro_steps": "1) npx vitest run audit/release/import-shape (server side). 2) DEV_PORT=8703 FAKE_PORT=8713 ./scripts/dev-fresh.sh; python3 -I audit/release/scripts/import_crash.py (imports a COMPLETED decision whose audit is {wisdom_rule, quadrant, resulting_flag} and opens #/d/<id>/audit).",
    "suggested_fix": "In validateDecision run imported AI fields through the same normalisers the coach uses (parseAudit, parseTriage, parseChallenge, normalizeCategory) and drop them when they fail, instead of spreading `d as unknown as ExportedDecision`. Defensively render `(a.key_lessons ?? [])` in public/js/decision.js:699. Add an import test with a malformed audit.",
    "evidence": "Scratch test output: imported 1, skipped [], stored audit {\"wisdom_rule\":...} (no key_lessons), triage 42, category \"not-a-category\", wisdom_category \"7.0\". Browser: page title \"Something went wrong\", body \"Cannot read properties of undefined (reading 'length')\" (public/js/decision.js:699). Screenshot audit/release/import-audit-crash.png. Bound fields: src/export.ts:231, 236-237, 273."
  },
  {
    "id": "REL-003",
    "severity": "P1",
    "title": "README says Node.js 20 or newer, but the locked wrangler refuses to run below Node 22.19",
    "file": "README.md",
    "line": 19,
    "repro_steps": "grep -n MIN_NODE_VERSION node_modules/wrangler/bin/wrangler.js; node -e \"const l=require('./package-lock.json');console.log(l.packages['node_modules/wrangler'].engines, l.packages['node_modules/miniflare'].engines)\"",
    "suggested_fix": "Change README.md:19 to 'Node.js 22.19 or newer (the current LTS)', add \"engines\": {\"node\": \">=22.19\"} to package.json so npm warns early.",
    "evidence": "node_modules/wrangler/bin/wrangler.js:7 `const MIN_NODE_VERSION = \"22.19.0\"` and line 34 prints 'Wrangler requires at least Node.js v22.19.0'. Lockfile engines: wrangler 4.176.0 node >=22.19.0, miniflare >=22.19.0, undici >=22.19.0. Option B step 1 (`npx wrangler login`) would stop on Node 20/22.0-22.18. (Running under Node 20 was blocked in this sandbox, so this is from the version check, not a live run.)"
  },
  {
    "id": "REL-004",
    "severity": "P1",
    "title": "Three different 'X of 7 done' calculations disagree: the Log says 7 of 7 while the draft says 5 of 7; the server's lock_progress is never used",
    "file": "public/js/log.js",
    "line": 7,
    "repro_steps": "DEV_PORT=8703 FAKE_PORT=8713 ./scripts/dev-fresh.sh; python3 -I audit/release/scripts/progress_diverge.py (a draft whose chosen option isn't in its options and whose review date is in the past).",
    "suggested_fix": "Keep one rule. Either make the server's lockProgress match lockProblems (chosen in options, review date in the future) and render d.lock_progress in log.js, or share one checks() module between log.js and decision.js and delete lock_progress from the API. Add a unit test that lockProgress == 7 implies lockProblems is empty.",
    "evidence": "Output: server lock_progress {done: 7, total: 7}; Log list 'Progress check | Draft | 7 of 7 done'; draft screen '5 of 7 done'. Screenshots audit/release/progress-log.png, progress-draft.png. Implementations: src/decisions.ts:97 (lockProgress, no 'chosen in options' or 'future date' check), public/js/log.js:7-20 (same gaps), public/js/decision.js:86-97 (checks both). grep: lock_progress appears in no file under public/."
  },
  {
    "id": "REL-005",
    "severity": "P1",
    "title": "Weak test: 'sends ... with the key in a header' never checks the header; removing the API key header passes all 91 tests",
    "file": "test/gemini.test.ts",
    "line": 44,
    "repro_steps": "audit/release/scripts/mutate.sh M1 src/gemini.ts 'headers: { \"x-goog-api-key\": this.apiKey, ...(' 'headers: { ...('  (runs on the copy in /tmp/release/mut)",
    "suggested_fix": "Record request headers in test/fake-gemini.ts (calls.push({..., headers: new Headers(init?.headers)})) and assert headers.get('x-goog-api-key') === 'test-key' in that test, plus in 'keeps the key out of the URL'.",
    "evidence": "Mutant M1 (src/gemini.ts:32 header removed): 'Test Files 9 passed (9), Tests 91 passed (91)'. Every real Gemini call would then be unauthenticated with no test failing."
  },
  {
    "id": "REL-006",
    "severity": "P1",
    "title": "Weak test: session renewal ('renewed daily on use') is untested; disabling it passes all tests",
    "file": "test/auth.test.ts",
    "line": 98,
    "repro_steps": "audit/release/scripts/mutate.sh M4 src/auth.ts 'if (now - row.last_seen > DAY_MS) {' 'if (false) {'",
    "suggested_fix": "Add a test: sign in, set sessions.last_seen and expires_at to 2 days ago / 1 day ahead via env.DB, call /api/auth/session, assert expires_at moved to ~now+180 days and last_seen updated.",
    "evidence": "Mutant M4 (src/auth.ts:157): 91/91 pass. PROGRESS.md:14 claims 'renewed daily on use' and README.md:101 promises staying signed in; a regression would sign the phone out 180 days after the first sign-in with no test failing."
  },
  {
    "id": "REL-007",
    "severity": "P1",
    "title": ".npmrc legacy-peer-deps is load-bearing for a different reason than its comment says; npm ci fails without it",
    "file": ".npmrc",
    "line": 1,
    "repro_steps": "mkdir /tmp/release/ci-noflag; cp package.json package-lock.json there; npm ci  -> EUSAGE. Then in another copy without .npmrc: npm install (no ERESOLVE), npm ci, npx tsc --noEmit, npx tsc --noEmit -p test, npx vitest run test/ (copy at /tmp/release/mut).",
    "suggested_fix": "Delete .npmrc, regenerate package-lock.json with plain `npm install`, commit both. Fix PROGRESS.md:77. If kept, correct the comment: the real conflict is @types/node@18 (from the `cloudflare` package) against vitest/vite's optional @types/node peer, not the test plugin's vitest range.",
    "evidence": "Without .npmrc: `npm ci` -> 'Invalid: lock file's @types/node@18.19.130 does not satisfy @types/node@26.6.12 ... Missing: undici-types@5.26.5'. @cloudflare/vitest-plugin 1.13.0 peer is `vitest ^4.1.0 || ^5.0.0` and vitest is 4.1.12, so the comment's reason does not hold. Without the flag, `npm install` resolves with 0 ERESOLVE, then `npm ci` exits 0, tsc (src + test) clean and Vitest 91/91. Because the lockfile was generated with the flag, any install that loses the dotfile fails (see Not confirmed: Option A upload path)."
  },
  {
    "id": "REL-008",
    "severity": "P2",
    "title": "Weak tests: the status filter test is vacuous and making a decision non-private is never tested",
    "file": "test/decisions.test.ts",
    "line": 192,
    "repro_steps": "1) npx vitest run test/decisions.test.ts -t 'filters the list by status' (passes alone on an empty DB). 2) audit/release/scripts/mutate.sh M2 src/decisions.ts 'status = upper as Status;' 'status = raw as Status;'. 3) audit/release/scripts/mutate.sh M3 src/db.ts '\"UPDATE decisions SET is_private = 0, updated_at = ?2 WHERE id = ?1\"' '\"UPDATE decisions SET updated_at = ?2 WHERE id = ?1\"'",
    "suggested_fix": "Filter test: create one LOCKED and one DRAFT in the test itself, assert length >= 1 and that the DRAFT is absent. Privacy test: after is_private:true, PUT is_private:false and assert is_private === false. Note `?status=` is not used by public/js at all; consider deleting it instead.",
    "evidence": "Isolated run: 'Tests 1 passed | 10 skipped' with zero LOCKED rows (`[].every(...)` is true). M2 (filter returns []): 91/91 pass. M3 (un-private becomes a no-op): 91/91 pass. grep 'status=' public/ finds nothing."
  },
  {
    "id": "REL-009",
    "severity": "P2",
    "title": "`npm run check` doesn't type-check the tests, and `npm test` runs every *.test.ts in the repo",
    "file": "package.json",
    "line": 11,
    "repro_steps": "In /tmp/release/mut append `export const typeErrorProbe: number = \"not a number\";` to test/helpers.ts; npm run check -> exit 0; npx tsc --noEmit -p test -> TS2322. `npx vitest list --filesOnly` in the repo lists audit/perf and audit/release files.",
    "suggested_fix": "\"typecheck\": \"tsc --noEmit && tsc --noEmit -p test\"; add `include: [\"test/**/*.test.ts\"]` to the test block of vitest.config.ts.",
    "evidence": "npm run check exit 0 with 'Tests 91 passed'; tsc -p test: 'test/helpers.ts(44,14): error TS2322'. README.md:146 describes `npm run check` as 'TypeScript + Vitest'. vitest list shows audit/perf/querycount.test.ts and audit/release/*.test.ts."
  },
  {
    "id": "REL-010",
    "severity": "P2",
    "title": "README Option A fallback (run the SQL in the D1 Console, deploy with `npx wrangler deploy`) breaks every future migration",
    "file": "README.md",
    "line": 60,
    "repro_steps": "npx wrangler d1 execute DB --local --persist-to /tmp/release/console-path --file migrations/0001_init.sql; npx wrangler d1 migrations apply DB --local --persist-to /tmp/release/console-path",
    "suggested_fix": "Tell the user to grant the build token D1 Edit instead, or to run `npx wrangler d1 migrations apply DB --remote` once from a terminal. If the Console path stays, say plainly that future migrations must also be pasted by hand, and fix README.md:68.",
    "evidence": "Second command: 'ERROR table decisions already exists at offset 610: SQLITE_ERROR'. The Console path doesn't record d1_migrations, and README.md:68 ('Cloudflare deploys again, applying any new database migrations first') is false once the deploy command is `npx wrangler deploy`."
  },
  {
    "id": "REL-011",
    "severity": "P2",
    "title": "README quotes and claims that don't match the app",
    "file": "README.md",
    "line": 137,
    "repro_steps": "grep -n \"offered to your key\" README.md public/js/wisdom.js; grep -n \"refuses to start\" README.md; grep -n not_configured src/auth.ts",
    "suggested_fix": "README.md:137 quote the real text \"isn't offered to your key\". README.md:38 say 'sign-in is refused' (the Worker runs; login answers 503). Option B step 5: mention that `migrations apply --remote` asks to confirm (y).",
    "evidence": "README.md:137 \"Not offered to your key\" vs public/js/wisdom.js:173 \"isn't offered to your key. Pick one from the list below.\" README.md:38 'The app refuses to start with anything shorter' vs src/auth.ts:102-107 (only POST /api/auth/login returns 503 not_configured; health and static files work). `wrangler d1 migrations apply` printed '? About to apply 1 migration(s) ... continue?'. Every other UI label, number and message checked matched (see Passed checks)."
  },
  {
    "id": "REL-012",
    "severity": "P2",
    "title": "Dead CSS: .step-no, .date-row and .kv are never produced by any markup",
    "file": "public/css/app.css",
    "line": 145,
    "repro_steps": "python3 -I audit/release/scripts/unused_css.py /home/claude/v2/decision-log",
    "suggested_fix": "Delete app.css:145, 175-176, 296-298.",
    "evidence": "Script: 97 class selectors parsed; only .step-no, .date-row, .kv have no matching token in public/js/*.js or index.html (.impact-hat/-haircut/-tattoo are produced by `impact-${type}` in util.js). grep finds no other use; all three arrived unused in 0bd3f7d."
  },
  {
    "id": "REL-013",
    "severity": "P2",
    "title": "A Python bytecode file is committed and .gitignore doesn't cover __pycache__",
    "file": ".gitignore",
    "line": 1,
    "repro_steps": "git ls-files scripts/__pycache__; git check-ignore -v scripts/__pycache__/x.pyc (exit 1)",
    "suggested_fix": "git rm --cached scripts/__pycache__/ui_check.cpython-313.pyc; add `__pycache__/` and `*.pyc` to .gitignore.",
    "evidence": "git ls-files lists scripts/__pycache__/ui_check.cpython-313.pyc (added in 0bd3f7d); check-ignore exit 1."
  },
  {
    "id": "REL-014",
    "severity": "P2",
    "title": "Unused devDependency @cloudflare/workers-types (types come from worker-configuration.d.ts)",
    "file": "package.json",
    "line": 17,
    "repro_steps": "In /tmp/release/mut: mv node_modules/@cloudflare/workers-types aside; npx tsc --noEmit && npx tsc --noEmit -p test",
    "suggested_fix": "Remove it from devDependencies (wrangler types already generates runtime types).",
    "evidence": "'TSC OK without workers-types'. The only reference in the repo is package.json:17."
  },
  {
    "id": "REL-015",
    "severity": "P2",
    "title": "Order-dependent tests, and global settings toggled without try/finally",
    "file": "test/coach.test.ts",
    "line": 235,
    "repro_steps": "npx vitest run test/coach.test.ts -t \"keyword matching only\"",
    "suggested_fix": "Seed the needed completed decision inside the test. Restore ai_enabled/model_overrides in afterEach (or try/finally) in coach.test.ts:148-158, chat.test.ts:179-186, check.test.ts:45-67, gemini.test.ts:30-33, so one failure doesn't cascade.",
    "evidence": "Run alone: \"expected 'none yet: complete a few reviews first' to contain 'private'\" (1 failed). It passes only after earlier tests leave completed decisions behind. decisions.test.ts 'filters the list by status' also relies on earlier rows (REL-008)."
  },
  {
    "id": "REL-016",
    "severity": "P2",
    "title": "Coverage gaps: 405 path, AI-output normalisation, markdown.js and all front-end JS have no tests",
    "file": "src/coach.ts",
    "line": 208,
    "repro_steps": "audit/release/scripts/mutate.sh M5 src/router.ts 'if (pathMatched) throw' 'if (false) throw'; mutate.sh M8 src/coach.ts 'quadrant: pick(o.quadrant, [\"earned_win\", \"dumb_luck\", \"bad_break\", \"deserved_loss\", \"mixed\"], \"mixed\"),' 'quadrant: s(o.quadrant),'; python3 -I audit/release/scripts/route_map.py .",
    "suggested_fix": "Add pure unit tests for parseTriage/parseChallenge/parseAudit/cosine/extractText (exported but only exercised through the fake's happy path), a 405 test, 409 tests for structure/triage/challenge on non-drafts and audit on non-completed, export ?format=xml -> 400, check-gemini list failure (listed:null). Add a node-run unit test for public/js/markdown.js (escaping, javascript: links) and the progress rule.",
    "evidence": "M5 (405 becomes 404): 91/91 pass. M8 (audit quadrant no longer normalised): 91/91 pass. route_map.py: all 30 routes are called by at least one test, but no test asserts status 405 or 409 on the coach routes. No test imports anything from public/. (M7, removing the ``` fence strip in parseJsonText, also survives but is an equivalent mutant: the {...} fallback still parses.)"
  },
  {
    "id": "REL-017",
    "severity": "P2",
    "title": "Pattern drift: redundant/unsafe casts, a swallowed error, duplicated ID regex and enums, inconsistent responses",
    "file": "src/check.ts",
    "line": 28,
    "repro_steps": "Read the listed lines; grep -n '[0-9a-fA-F-]{36}' src/*.ts public/js/*.js",
    "suggested_fix": "Drop `as Models` (ai.models is already Models). Log non-ApiError failures in chat.ts:196 (console.error) before mapping them to a friendly message. Rename export.ts mdEscape to normaliseNewlines or make it escape '#', '*', newlines in headings. Export one ID pattern and one TIERS/IMPACTS list from types.ts. Return withProgress() from coach routes or drop lock_progress (REL-004). Use SECURITY_HEADERS for the 204 in decisions.ts:202 like chat.ts:121.",
    "evidence": "src/check.ts:28 `ai.models as Models` (gemini.ts:23 declares `readonly models: Models`). src/chat.ts:196 discards non-ApiError errors without logging. src/export.ts:88 mdEscape only replaces CRLF. The ID regex appears 5 times (chat.ts:223, coach.ts:435, decisions.ts:267, export.ts:175, main.js:101-102). Coach routes return the bare decision (coach.ts:408, 421, 432) while decision routes add lock_progress. decisions.ts:202 hand-builds 204 headers without nosniff/Referrer-Policy. stale history comments at decisions.ts:233-236 ('added in Task 6'). No `any` in src/, no debug code, tsc --noUnusedLocals --noUnusedParameters is clean for src and (checkJs) public/js."
  },
  {
    "id": "REL-018",
    "severity": "P2",
    "title": "tasks.json/PROGRESS.md claim more than the tests prove (test counts are accurate)",
    "file": "tasks.json",
    "line": 1,
    "repro_steps": "Per commit: git show <c>:test/<file> | grep -c it( ; compare with the Gate/Task evidence. Mutants M4, M8 above.",
    "suggested_fix": "Reword Task 6 evidence ('outputs validated/normalized') to what is tested, or add the parse* unit tests. PROGRESS.md:14 'renewed daily on use': add the REL-006 test. PROGRESS.md:77 '.npmrc ... test plugin's peer range': correct per REL-007.",
    "evidence": "Test counts match git exactly: 1762790=13, c7f3cbb=27, d0c33d0=38, 910fa9c=47, e887f07=63, ff0e246=76, 1b2312b=86, 0bd3f7d=86, 3d96018=91, HEAD=91 (tasks.json Tasks 2-8 and Gates A-D). Task 14's 'forcing listed=true fails a test' is true (mutant M6 fails 'flags an active model id'). Not backed: Task 6 acceptance 'outputs validated/normalized' (M8 survives), PROGRESS.md:14 renewal (M4 survives), PROGRESS.md:77 rationale (REL-007)."
  }
]
```
