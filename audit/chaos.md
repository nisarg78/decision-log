# Chaos QA audit (chaos-qa)

Findings: **2 P0, 7 P1, 9 P2**.

## What I ran
- **Method.** I used the agentic-council **edge-case-enumeration** skill (input boundaries, state combinations, concurrency, temporal and session edges) and the **failure-mode-analysis** skill (component list: phone storage / service worker / Worker / D1 / Gemini, then failure modes per component and the cascades a user sees) to build the test matrix below.
- **Own server.** `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then I replaced the stock fake with **`audit/chaos/chaos-gemini.mjs`**, a configurable fake Gemini. Its control endpoint is `POST /__mode {"generate"|"stream"|"embed": mode, "count": n}`, with modes ok, 429 (Retry-After 1), 429-noretry, 429-long (Retry-After 30), 500, 503 (HTML), badjson, truncated, empty, hang, drop (socket destroyed mid-SSE), streamhang, slow (a 60 s healthy stream). `GET /__stats` returns call counts.
- **Vitest:** `audit/chaos/api.test.ts` (19 tests, run with `npx vitest run audit/chaos --reporter=verbose --silent=false`; every test logs a `CHAOS:` line). Output: `audit/chaos/results/vitest.log`.
- **Playwright (Python, Chrome, 390x844):** `ui_races.py`, `ui_ghost.py`, `ui_offline.py`, `ui_offline_toasts.py`, `ui_upstream.py`, `ui_inputs.py`, `ui_dump_long.py`, with helpers in `lib.py`. JSON results are in `audit/chaos/results/*.json` and screenshots in `audit/chaos/shots/`. curl checks: `c.sh`, `chat_hang.sh` (outputs `results/chat-*.txt`).
- **Simulation methods.** Lost responses: `route.fetch()` then `route.abort()`. Slow responses: held routes released later. Offline: `context.set_offline`, with the service worker controlling the page. Session expiry: `wrangler d1 execute … UPDATE sessions SET expires_at = 0` on my local D1.
- **Limits.** A real iPhone, real Gemini and production D1 weren't available. A Playwright double click stands in for an iOS double tap: the app sets touch-action: manipulation, so two quick taps become two clicks. I stopped my server and fake when I finished.

## Findings

### CHAOS-1 (P0): A double tap goes straight through the confirmation sheet: it completes or locks with no confirmation, or the second tap flips "Keep private" (a private decision becomes public and its text is embedded by Gemini)

- **Where:** `public/js/util.js:75`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. Run `python3 audit/chaos/ui_ghost.py`. (A) On a review whose "Complete the review" button sits at the bottom of the screen, a double tap on it: the first tap opens the sheet and the second lands on the sheet's "Complete it" button, which is in the same spot. (B) The same happens with "Lock decision" when it is scrolled to the bottom. (C) A double tap on "Lock it" in the sheet: the first tap closes the sheet and locks, and the second tap hits whatever is under it. With "Keep private" in that spot, the toggle flips.
- **Suggested fix:** After any sheet closes, ignore taps on the page for about 400 ms (for example set `inert` on #app and remove it in a setTimeout), and ignore clicks with `event.detail > 1` on Lock/Complete/Delete and on the sheet buttons. Don't put the sheet's confirm button where the trigger button was. Turning "Keep private" off should ask for confirmation first.
- **Evidence:** audit/chaos/results/ui_ghost.json: double_tap_complete -> status COMPLETED, no sheet ever seen (shots/ghost-complete-done.png); double_tap_lock_at_bottom -> status LOCKED, sheet_open 0; double_tap_lock_it_private_True -> private_before true, private_after false, has_embedding true, toasts ["No longer private.", "Locked."] (shots/ghost-lockit-private-True.png: the Locked screen gives no hint that it is now public); double_tap_lock_it_private_False -> private_after true.

### CHAOS-2 (P0): Offline sync and autosave overwrite newer server data with no version check (lost updates: phone vs laptop, and two tabs)

- **Where:** `public/js/store.js:85`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py clobber`: the phone opens a draft, goes offline and edits the reasoning. A second device then saves a newer statement, reasoning and success criteria. The phone comes back online, and syncDrafts PUTs its whole stale phase1. `python3 audit/chaos/ui_races.py tabs`: tab A saves a reasoning edit, then tab B (opened earlier) edits the statement, and B's autosave PUTs its stale reasoning.
- **Suggested fix:** Send the `updated_at` the edit was based on with PUT /draft (If-Match or a body field), and have the server answer 409 when it differs. The app should then keep both versions and let the user choose, or merge field by field (send only the fields that changed). Don't show "Your draft is synced" when there was a conflict.
- **Evidence:** results/ui_offline.json sync_clobbers_newer_server: laptop_put 200, final_statement "Whether to trial a four-day week." (old), final_success "Same tickets shipped." (old), laptop_edits_lost true, toast "Back online. Your draft is synced."; results/ui_races.json two_tabs: server_after_A "A-EDIT reasoning typed in tab A", final_reasoning "Two teams did it.", lost_A_edit true.

### CHAOS-3 (P1): Lock or Complete reaches the server but the reply is lost: second confirm, a false error, an editable stale Draft screen, and a reflection left on the phone for good

- **Where:** `public/js/decision.js:461`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_races.py lostlock lostcomplete`. A Playwright route runs route.fetch() (the server does the work) and then route.abort('connectionreset').
- **Suggested fix:** On a network error or a 409 from lock/complete, GET the decision again. If it has already moved to LOCKED/COMPLETED, treat that as success: clear the draft or reflection, then render the new state. Remove the recursive `return lock()`. When a decision is loaded and isn't PENDING_REVIEW, drop its `dl:reflect:<id>` key.
- **Evidence:** results/ui_races.json lost_lock_response: a second sheet "Lock this decision?", then toast "Can't lock: this decision is LOCKED (needs DRAFT).", screen "Draft", server_status LOCKED (shots/lost-lock-response.png); lost_lock_then_edit: "Not saved to the server: Can't edit: this decision is LOCKED (needs DRAFT)."; lost_complete_response: first toast "You're offline, or the server can't be reached." (while online), retry toast "Can't complete the review: this decision is COMPLETED", reflection_left_in_storage true, still true after reload (shots/lost-complete-retry.png).

### CHAOS-4 (P1): Late responses draw over whatever screen you're on, which can leave you stuck without the tab bar and with a Back arrow that does nothing

- **Where:** `public/js/decision.js:28`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_races.py navload navlock`. The GET for a decision (or the POST /lock) is held. The user goes back to the Log, then the response is released.
- **Suggested fix:** Keep a navigation counter in main.js route(). Each view captures it and checks it after every await before calling frame() or renderLocked(). The lock/complete handlers should also check it before renderLocked() or app.go(). Back links should call app.go() so they still work when the hash is already #/.
- **Evidence:** results/ui_races.json back_during_load: url_hash "#/" but screen "Draft" (shots/nav-back-during-load.png); back_during_lock: before the response the screen was "Decision Log", after it "Locked" at #/ with tabbar 0; back_arrow_after_stale_render: still "Locked" (shots/nav-back-during-lock.png). Completing has the same pattern (decision.js:648 calls app.go after a wait of up to 45 s).

### CHAOS-5 (P1): Healthy streamed chat replies are cut off at 45 s and saved as "(reply interrupted)"

- **Where:** `src/gemini.ts:34`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `curl -XPOST 127.0.0.1:8714/__mode -d '{"stream":"slow","count":1}'` (one SSE chunk every 5 s for 60 s), then POST /api/chat/threads/<id>/messages (see audit/chaos/c.sh). AbortSignal.timeout(TIMEOUT_MS) covers reading the whole body, not just waiting for the first byte.
- **Suggested fix:** Use a time-to-first-byte timeout plus an idle timeout that resets on every chunk (for example 30 s), with a much larger overall cap for streams (for example 5 min). Keep the 45 s limit for generateContent.
- **Evidence:** audit/chaos/results/chat-slow-stream.txt: 9 deltas, then `event: error {"error":"The reply was interrupted."}` at [HTTP 200 45.02s]. The saved message is "Part 1. ... Part 9. \n\n_(reply interrupted)_".

### CHAOS-6 (P1): Completing a review waits for the AI audit (45 s when Gemini hangs) after the review is already saved

- **Where:** `src/decisions.ts:255`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_upstream.py hang` (the fake never answers generateContent).
- **Suggested fix:** Return as soon as completeDecision has run, and run the audit in ctx.waitUntil() as embedAfterLock does. The Audit tab can show "Audit in progress" and poll, or offer "Run the audit". At least use a shorter timeout for this call.
- **Evidence:** results/ui_upstream.json complete_upstream_hang: server_status_while_waiting COMPLETED after 1.5 s, but the button shows "Completing, then auditing…" until 45.6 s, then toast "Review saved. No audit: Gemini took too long to answer." (shots/complete-upstream-hang.png). With a 429 that has Retry-After ≤ 8 s first, the wait is up to about 53 s (gemini.ts:41-44).

### CHAOS-7 (P1): "Sign out of this phone" while offline doesn't sign out: the session cookie survives and the app is signed in again on the next online load

- **Where:** `public/js/wisdom.js:155`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py signout`: go offline, sign out, go online, reload.
- **Suggested fix:** If POST /api/auth/logout fails, say that signing out needs a connection, or store a 'logout pending' flag that boot() checks before /api/auth/session, sending the logout first and not treating the user as signed in until it succeeds.
- **Evidence:** results/ui_offline.json sign_out_offline: the sign-in screen was shown, then after reloading online signed_in_again_after_reload_online true, session {"authenticated": true} (shots/signout-offline-reload.png).

### CHAOS-8 (P1): Text over the limits: drafts silently stop saving, errors use internal field names, and Lock says "try again in a moment" forever

- **Where:** `public/js/decision.js:452`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_inputs.py` (50 KB pasted into reasoning, then Lock twice; 50 KB reflection, then Complete) and `python3 audit/chaos/ui_dump_long.py` (Quick Dump note and Write-it-myself context over 5000 characters). For imports: `npx vitest run audit/chaos` test 'restored draft with a long description can never be saved again'.
- **Suggested fix:** Show a character counter (and a maxlength where it helps) on the textareas, using the server's limits (count code points). Map field keys to their labels in errors. In lock(), show the real save error rather than 'try again'. Make create accept the same 8000 characters that Quick Dump allows, or cut the note. Validate description length on import, or exempt an unchanged description in PUT /draft.
- **Evidence:** results/ui_inputs.json draft_50kb: saved_state "Not saved to the server: reasoning_and_evidence is too long (max 5000 characters).", lock toast "Your latest changes aren't on the server yet. Try again in a moment." before and after waiting, server_len 17 (shots/draft-50kb-lock.png); reflection_50kb: "actual_outcome is too long (max 5000 characters)."; ui_dump_long.json: "description is too long (max 5000 characters)." on a field labelled "What are you deciding?"; vitest.log: import with a 20,000-char description -> 200, then autosave -> 400.

### CHAOS-9 (P1): Chat: a dropped connection after sending leads to duplicate questions and replies, and failed sends leave orphan user turns

- **Where:** `public/js/ask.js:113`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py midsend` (route.fetch, then abort: the server saves the question and generates the full reply in waitUntil, but the app gets a network error and the user taps Send on the restored text). For orphan turns: `npx vitest run audit/chaos` test 'upstream error before any text'.
- **Suggested fix:** After a network error, GET the thread and render what the server saved before restoring the text. Send a client-generated message id (idempotency key) so a resend is ignored. On the server, if no reply text was produced, delete the user message (or keep it, but don't send two user turns in a row).
- **Evidence:** results/ui_offline.json chat_drop_then_resend: box_after_failure keeps the question; messages: user 'question sent as the train enters a tunnel', model reply, the same user question again, a second model reply. ui_offline_toasts.json: toast "You're offline, or the server can't be reached." while online. vitest.log: after an upstream 500, the retry sends roles 'user,user' to Gemini.

### CHAOS-10 (P2): A JSON `null` body gives 500 internal on 8 routes

- **Where:** `src/http.ts:39`
- **Repro:** `npx vitest run audit/chaos` test 'a JSON `null` body gives 500 internal on several routes'.
- **Suggested fix:** readJson: reject anything that isn't a plain object with 400 bad_request.
- **Evidence:** vitest.log: POST /api/decisions, PUT /draft, PUT /privacy, POST /structure, POST /chat/threads, PUT /chat/threads/:id, POST /messages and PUT /settings all -> 500 internal (TypeError: Cannot read properties of null).

### CHAOS-11 (P2): PUT /draft without a phase1 object (or with a string) wipes every Phase 1 answer and returns 200

- **Where:** `src/decisions.ts:193`
- **Repro:** `npx vitest run audit/chaos` tests 'PUT /draft with only a title…' and 'phase1 given as a string…'.
- **Suggested fix:** Require phase1 to be an object (400 otherwise), or treat a missing phase1 as 'unchanged'.
- **Evidence:** vitest.log: title-only PUT -> 200, statement "" and options []; phase1:'oops' -> 200, reasoning "".

### CHAOS-12 (P2): A truncated Gemini response gives a generic 500, and raw parser or HTML text leaks into user messages

- **Where:** `src/gemini.ts:74`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_upstream.py complete coach`, and `npx vitest run audit/chaos` test 'truncated upstream JSON on a coach route…'.
- **Suggested fix:** Wrap res.json() in try/catch and throw ApiError(502, 'ai_error', 'Gemini sent an incomplete answer. Try again.'). Strip HTML and cap upstream error text before showing it.
- **Evidence:** results/ui_upstream.json triage_upstream.truncated: toast "Something went wrong on the server."; complete_upstream_truncated: "Review saved. No audit: Unterminated string in JSON at position 52 (line 1 column 53)"; complete_upstream_503: "…Gemini error (HTTP 503): <html>Service Unavailable</html>".

### CHAOS-13 (P2): Restore and create count differently: decisions with 101-200 astral-character titles are dropped on restore, and imported chat messages have no size limit

- **Where:** `src/export.ts:177`
- **Repro:** `npx vitest run audit/chaos` tests 'title of 150 emoji…' and 'import accepts unbounded chat message content'.
- **Suggested fix:** Use the same code-point count as decisions.ts text() (`[...title].length`), and cap imported message content (for example at MAX_MESSAGE, or a larger documented limit).
- **Evidence:** vitest.log: create with a 150-emoji title -> 201; restore -> imported 0, skipped 'missing or too-long title'; a 2,000,000-char chat message imported -> 200, stored length 2000000.

### CHAOS-14 (P2): Offline edits are discarded without a word when the draft was locked or deleted elsewhere

- **Where:** `public/js/store.js:99`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py lockedelsewhere`.
- **Suggested fix:** Before clearing a draft after 404/409, tell the user (a toast, or a sheet offering to copy the text), or keep the text as a recoverable note.
- **Evidence:** results/ui_offline.json offline_edit_after_lock_elsewhere: toasts [], local_draft_kept false (shots/offline-edits-dropped.png).

### CHAOS-15 (P2): After signing in again (session expired mid-edit), unsynced drafts aren't synced until the app restarts

- **Where:** `public/js/main.js:86`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py expiry` (runs `UPDATE sessions SET expires_at = 0` on the local D1 while the user is typing).
- **Suggested fix:** Call syncDrafts() right after a successful sign-in.
- **Evidence:** results/ui_offline.json session_expiry_mid_edit: the sign-in screen is shown and the local copy is kept (good). After signing in, the Log says "Not synced yet", and server_after_open_and_leave is still the old statement.

### CHAOS-16 (P2): Chat: a question over the limit leaves a phantom bubble and an empty "New chat" thread, and after an upstream error the question is gone from the box

- **Where:** `public/js/ask.js:100`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_inputs.py` (a 9000-char question) and `python3 audit/chaos/ui_offline.py chatupstream`.
- **Suggested fix:** Check the length (8000 code points) before creating the thread or inserting the bubble, and remove the bubble on failure. Keep the question in the box until the reply starts.
- **Evidence:** results/ui_inputs.json chat_9000: toast "Messages are limited to 8000 characters.", bubbles_on_screen 1, threads_named_new_chat 1; ui_offline.json chat_upstream_ui: box '' after drop, 429 and 500.

### CHAOS-17 (P2): Restore from a backup shows no busy or progress state, so a second restore can start while the first is still running

- **Where:** `public/js/wisdom.js:193`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_races.py restore`.
- **Suggested fix:** Use busy() on #import-btn with a 'Restoring part n of m…' label, and ignore new picks while a restore runs.
- **Evidence:** results/ui_races.json restore_twice: import_button_disabled_while_running false (shots/restore-in-flight.png). The server held up: decisions_before 20 = decisions_after 20, with no duplicates.

### CHAOS-18 (P2): Reviews started early show "Review due since <future date>" in the Log

- **Where:** `public/js/log.js:36`
- **Repro:** Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. Lock a decision with a review date 3 months out, tap "Review it now", then open the Log.
- **Suggested fix:** When review_date is later than today, show "Reviewing early (due <date>)".
- **Evidence:** shots/odd-titles-log.png: "Review due since Mar 19, 2027" on 2026-12-19.

## Not confirmed
- **PUT /draft racing POST /lock (lost update).** lock() reads, validates and then writes phase1 with no `WHERE status='DRAFT'` or version guard, so in theory a PUT acknowledged in between could be overwritten. In 50 `Promise.all` runs, local workerd always ran them one after the other: PUT first meant the locked text was NEW; lock first meant the PUT got 409. I saw no lost update.
- **Two `user` turns in a row (CHAOS-9).** They are sent to Gemini, but whether the real API rejects them couldn't be tested without a key.
- **Two submits of the reflection form in the same tick.** Two POST /complete calls go out and the second gives a 409 error toast after the success. This needs synthetic `requestSubmit()` twice; real taps can't do it because the sheet opens synchronously.

## Passed checks
- **Double submit.** "Start the draft" (double click and Enter twice), Quick Dump "Turn into a draft", and chat Send (double click and Ctrl+Enter twice) each created exactly one record or message (results/ui_races.json).
- **API double lock / double complete (Promise.all).** Always [200, 409], with one embedding and one audit call per decision. Two concurrent restores of the same file never duplicated rows.
- **Offline.** The service worker serves the shell. A reload while offline keeps both the unsaved draft and the unsaved reflection. Lock, Complete, New, Delete, Restore and Ask all refuse offline with clear messages. After reconnecting the draft syncs, nothing is duplicated, and the Log drops "Not synced yet". Locking right after reconnecting includes the offline edit. Going offline while a draft save is in flight loses nothing.
- **Upstream failures on Complete** (500, 503, 429 with Retry-After 30, truncated, empty, non-JSON, hang). The review is always saved, with audit_error. "Run the audit" works afterwards, and no spinner or disabled button is left behind. Triage buttons re-enable. Quick Dump falls back to a plain draft.
- **Chat SSE** (dropped mid-stream, hung before or after headers, 429, 500). The partial reply is saved with "(reply interrupted)", the error is shown in the bubble, no spinner remains and Send re-enables. The 429 retry works: with no Retry-After it retries once after 2 s; with Retry-After 30 it reports at once.
- **Validation.** Invalid dates (2026-02-30, 2026-2-3, 10000-01-01, ISO time strings), more than 20 options, title over 200, invalid JSON, a missing body, and numbers given as text are all answered with 4xx. 51 decisions -> 413. A 200k-deep nested array and a 10 MB body are handled without a crash. X-Local-Date is trusted only within ±1 day; +2 days and malformed values fall back to UTC.
- **Deep links.** Links to decision, audit or chat ids that don't exist show a clear message with a way back, and unknown hashes go to the Log. Sign-out warns about the number of unsynced drafts.
- **Odd text.** Null bytes, zero-width characters, RTL text and ZWJ emoji are stored and shown escaped. The Markdown renderer handles 100-240 KB hostile inputs in ≤11 ms, except many unclosed links (1.7 s for 240 KB, which is the perf auditor's area).

## JSON

```json
[
  {
    "id": "CHAOS-1",
    "severity": "P0",
    "title": "A double tap goes straight through the confirmation sheet: it completes or locks with no confirmation, or the second tap flips \"Keep private\" (a private decision becomes public and its text is embedded by Gemini)",
    "file": "public/js/util.js",
    "line": 75,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. Run `python3 audit/chaos/ui_ghost.py`. (A) On a review whose \"Complete the review\" button sits at the bottom of the screen, a double tap on it: the first tap opens the sheet and the second lands on the sheet's \"Complete it\" button, which is in the same spot. (B) The same happens with \"Lock decision\" when it is scrolled to the bottom. (C) A double tap on \"Lock it\" in the sheet: the first tap closes the sheet and locks, and the second tap hits whatever is under it. With \"Keep private\" in that spot, the toggle flips.",
    "suggested_fix": "After any sheet closes, ignore taps on the page for about 400 ms (for example set `inert` on #app and remove it in a setTimeout), and ignore clicks with `event.detail > 1` on Lock/Complete/Delete and on the sheet buttons. Don't put the sheet's confirm button where the trigger button was. Turning \"Keep private\" off should ask for confirmation first.",
    "evidence": "audit/chaos/results/ui_ghost.json: double_tap_complete -> status COMPLETED, no sheet ever seen (shots/ghost-complete-done.png); double_tap_lock_at_bottom -> status LOCKED, sheet_open 0; double_tap_lock_it_private_True -> private_before true, private_after false, has_embedding true, toasts [\"No longer private.\", \"Locked.\"] (shots/ghost-lockit-private-True.png: the Locked screen gives no hint that it is now public); double_tap_lock_it_private_False -> private_after true."
  },
  {
    "id": "CHAOS-2",
    "severity": "P0",
    "title": "Offline sync and autosave overwrite newer server data with no version check (lost updates: phone vs laptop, and two tabs)",
    "file": "public/js/store.js",
    "line": 85,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py clobber`: the phone opens a draft, goes offline and edits the reasoning. A second device then saves a newer statement, reasoning and success criteria. The phone comes back online, and syncDrafts PUTs its whole stale phase1. `python3 audit/chaos/ui_races.py tabs`: tab A saves a reasoning edit, then tab B (opened earlier) edits the statement, and B's autosave PUTs its stale reasoning.",
    "suggested_fix": "Send the `updated_at` the edit was based on with PUT /draft (If-Match or a body field), and have the server answer 409 when it differs. The app should then keep both versions and let the user choose, or merge field by field (send only the fields that changed). Don't show \"Your draft is synced\" when there was a conflict.",
    "evidence": "results/ui_offline.json sync_clobbers_newer_server: laptop_put 200, final_statement \"Whether to trial a four-day week.\" (old), final_success \"Same tickets shipped.\" (old), laptop_edits_lost true, toast \"Back online. Your draft is synced.\"; results/ui_races.json two_tabs: server_after_A \"A-EDIT reasoning typed in tab A\", final_reasoning \"Two teams did it.\", lost_A_edit true."
  },
  {
    "id": "CHAOS-3",
    "severity": "P1",
    "title": "Lock or Complete reaches the server but the reply is lost: second confirm, a false error, an editable stale Draft screen, and a reflection left on the phone for good",
    "file": "public/js/decision.js",
    "line": 461,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_races.py lostlock lostcomplete`. A Playwright route runs route.fetch() (the server does the work) and then route.abort('connectionreset').",
    "suggested_fix": "On a network error or a 409 from lock/complete, GET the decision again. If it has already moved to LOCKED/COMPLETED, treat that as success: clear the draft or reflection, then render the new state. Remove the recursive `return lock()`. When a decision is loaded and isn't PENDING_REVIEW, drop its `dl:reflect:<id>` key.",
    "evidence": "results/ui_races.json lost_lock_response: a second sheet \"Lock this decision?\", then toast \"Can't lock: this decision is LOCKED (needs DRAFT).\", screen \"Draft\", server_status LOCKED (shots/lost-lock-response.png); lost_lock_then_edit: \"Not saved to the server: Can't edit: this decision is LOCKED (needs DRAFT).\"; lost_complete_response: first toast \"You're offline, or the server can't be reached.\" (while online), retry toast \"Can't complete the review: this decision is COMPLETED\", reflection_left_in_storage true, still true after reload (shots/lost-complete-retry.png)."
  },
  {
    "id": "CHAOS-4",
    "severity": "P1",
    "title": "Late responses draw over whatever screen you're on, which can leave you stuck without the tab bar and with a Back arrow that does nothing",
    "file": "public/js/decision.js",
    "line": 28,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_races.py navload navlock`. The GET for a decision (or the POST /lock) is held. The user goes back to the Log, then the response is released.",
    "suggested_fix": "Keep a navigation counter in main.js route(). Each view captures it and checks it after every await before calling frame() or renderLocked(). The lock/complete handlers should also check it before renderLocked() or app.go(). Back links should call app.go() so they still work when the hash is already #/.",
    "evidence": "results/ui_races.json back_during_load: url_hash \"#/\" but screen \"Draft\" (shots/nav-back-during-load.png); back_during_lock: before the response the screen was \"Decision Log\", after it \"Locked\" at #/ with tabbar 0; back_arrow_after_stale_render: still \"Locked\" (shots/nav-back-during-lock.png). Completing has the same pattern (decision.js:648 calls app.go after a wait of up to 45 s)."
  },
  {
    "id": "CHAOS-5",
    "severity": "P1",
    "title": "Healthy streamed chat replies are cut off at 45 s and saved as \"(reply interrupted)\"",
    "file": "src/gemini.ts",
    "line": 34,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `curl -XPOST 127.0.0.1:8714/__mode -d '{\"stream\":\"slow\",\"count\":1}'` (one SSE chunk every 5 s for 60 s), then POST /api/chat/threads/<id>/messages (see audit/chaos/c.sh). AbortSignal.timeout(TIMEOUT_MS) covers reading the whole body, not just waiting for the first byte.",
    "suggested_fix": "Use a time-to-first-byte timeout plus an idle timeout that resets on every chunk (for example 30 s), with a much larger overall cap for streams (for example 5 min). Keep the 45 s limit for generateContent.",
    "evidence": "audit/chaos/results/chat-slow-stream.txt: 9 deltas, then `event: error {\"error\":\"The reply was interrupted.\"}` at [HTTP 200 45.02s]. The saved message is \"Part 1. ... Part 9. \\n\\n_(reply interrupted)_\"."
  },
  {
    "id": "CHAOS-6",
    "severity": "P1",
    "title": "Completing a review waits for the AI audit (45 s when Gemini hangs) after the review is already saved",
    "file": "src/decisions.ts",
    "line": 255,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_upstream.py hang` (the fake never answers generateContent).",
    "suggested_fix": "Return as soon as completeDecision has run, and run the audit in ctx.waitUntil() as embedAfterLock does. The Audit tab can show \"Audit in progress\" and poll, or offer \"Run the audit\". At least use a shorter timeout for this call.",
    "evidence": "results/ui_upstream.json complete_upstream_hang: server_status_while_waiting COMPLETED after 1.5 s, but the button shows \"Completing, then auditing…\" until 45.6 s, then toast \"Review saved. No audit: Gemini took too long to answer.\" (shots/complete-upstream-hang.png). With a 429 that has Retry-After ≤ 8 s first, the wait is up to about 53 s (gemini.ts:41-44)."
  },
  {
    "id": "CHAOS-7",
    "severity": "P1",
    "title": "\"Sign out of this phone\" while offline doesn't sign out: the session cookie survives and the app is signed in again on the next online load",
    "file": "public/js/wisdom.js",
    "line": 155,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py signout`: go offline, sign out, go online, reload.",
    "suggested_fix": "If POST /api/auth/logout fails, say that signing out needs a connection, or store a 'logout pending' flag that boot() checks before /api/auth/session, sending the logout first and not treating the user as signed in until it succeeds.",
    "evidence": "results/ui_offline.json sign_out_offline: the sign-in screen was shown, then after reloading online signed_in_again_after_reload_online true, session {\"authenticated\": true} (shots/signout-offline-reload.png)."
  },
  {
    "id": "CHAOS-8",
    "severity": "P1",
    "title": "Text over the limits: drafts silently stop saving, errors use internal field names, and Lock says \"try again in a moment\" forever",
    "file": "public/js/decision.js",
    "line": 452,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_inputs.py` (50 KB pasted into reasoning, then Lock twice; 50 KB reflection, then Complete) and `python3 audit/chaos/ui_dump_long.py` (Quick Dump note and Write-it-myself context over 5000 characters). For imports: `npx vitest run audit/chaos` test 'restored draft with a long description can never be saved again'.",
    "suggested_fix": "Show a character counter (and a maxlength where it helps) on the textareas, using the server's limits (count code points). Map field keys to their labels in errors. In lock(), show the real save error rather than 'try again'. Make create accept the same 8000 characters that Quick Dump allows, or cut the note. Validate description length on import, or exempt an unchanged description in PUT /draft.",
    "evidence": "results/ui_inputs.json draft_50kb: saved_state \"Not saved to the server: reasoning_and_evidence is too long (max 5000 characters).\", lock toast \"Your latest changes aren't on the server yet. Try again in a moment.\" before and after waiting, server_len 17 (shots/draft-50kb-lock.png); reflection_50kb: \"actual_outcome is too long (max 5000 characters).\"; ui_dump_long.json: \"description is too long (max 5000 characters).\" on a field labelled \"What are you deciding?\"; vitest.log: import with a 20,000-char description -> 200, then autosave -> 400."
  },
  {
    "id": "CHAOS-9",
    "severity": "P1",
    "title": "Chat: a dropped connection after sending leads to duplicate questions and replies, and failed sends leave orphan user turns",
    "file": "public/js/ask.js",
    "line": 113,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py midsend` (route.fetch, then abort: the server saves the question and generates the full reply in waitUntil, but the app gets a network error and the user taps Send on the restored text). For orphan turns: `npx vitest run audit/chaos` test 'upstream error before any text'.",
    "suggested_fix": "After a network error, GET the thread and render what the server saved before restoring the text. Send a client-generated message id (idempotency key) so a resend is ignored. On the server, if no reply text was produced, delete the user message (or keep it, but don't send two user turns in a row).",
    "evidence": "results/ui_offline.json chat_drop_then_resend: box_after_failure keeps the question; messages: user 'question sent as the train enters a tunnel', model reply, the same user question again, a second model reply. ui_offline_toasts.json: toast \"You're offline, or the server can't be reached.\" while online. vitest.log: after an upstream 500, the retry sends roles 'user,user' to Gemini."
  },
  {
    "id": "CHAOS-10",
    "severity": "P2",
    "title": "A JSON `null` body gives 500 internal on 8 routes",
    "file": "src/http.ts",
    "line": 39,
    "repro_steps": "`npx vitest run audit/chaos` test 'a JSON `null` body gives 500 internal on several routes'.",
    "suggested_fix": "readJson: reject anything that isn't a plain object with 400 bad_request.",
    "evidence": "vitest.log: POST /api/decisions, PUT /draft, PUT /privacy, POST /structure, POST /chat/threads, PUT /chat/threads/:id, POST /messages and PUT /settings all -> 500 internal (TypeError: Cannot read properties of null)."
  },
  {
    "id": "CHAOS-11",
    "severity": "P2",
    "title": "PUT /draft without a phase1 object (or with a string) wipes every Phase 1 answer and returns 200",
    "file": "src/decisions.ts",
    "line": 193,
    "repro_steps": "`npx vitest run audit/chaos` tests 'PUT /draft with only a title…' and 'phase1 given as a string…'.",
    "suggested_fix": "Require phase1 to be an object (400 otherwise), or treat a missing phase1 as 'unchanged'.",
    "evidence": "vitest.log: title-only PUT -> 200, statement \"\" and options []; phase1:'oops' -> 200, reasoning \"\"."
  },
  {
    "id": "CHAOS-12",
    "severity": "P2",
    "title": "A truncated Gemini response gives a generic 500, and raw parser or HTML text leaks into user messages",
    "file": "src/gemini.ts",
    "line": 74,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_upstream.py complete coach`, and `npx vitest run audit/chaos` test 'truncated upstream JSON on a coach route…'.",
    "suggested_fix": "Wrap res.json() in try/catch and throw ApiError(502, 'ai_error', 'Gemini sent an incomplete answer. Try again.'). Strip HTML and cap upstream error text before showing it.",
    "evidence": "results/ui_upstream.json triage_upstream.truncated: toast \"Something went wrong on the server.\"; complete_upstream_truncated: \"Review saved. No audit: Unterminated string in JSON at position 52 (line 1 column 53)\"; complete_upstream_503: \"…Gemini error (HTTP 503): <html>Service Unavailable</html>\"."
  },
  {
    "id": "CHAOS-13",
    "severity": "P2",
    "title": "Restore and create count differently: decisions with 101-200 astral-character titles are dropped on restore, and imported chat messages have no size limit",
    "file": "src/export.ts",
    "line": 177,
    "repro_steps": "`npx vitest run audit/chaos` tests 'title of 150 emoji…' and 'import accepts unbounded chat message content'.",
    "suggested_fix": "Use the same code-point count as decisions.ts text() (`[...title].length`), and cap imported message content (for example at MAX_MESSAGE, or a larger documented limit).",
    "evidence": "vitest.log: create with a 150-emoji title -> 201; restore -> imported 0, skipped 'missing or too-long title'; a 2,000,000-char chat message imported -> 200, stored length 2000000."
  },
  {
    "id": "CHAOS-14",
    "severity": "P2",
    "title": "Offline edits are discarded without a word when the draft was locked or deleted elsewhere",
    "file": "public/js/store.js",
    "line": 99,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py lockedelsewhere`.",
    "suggested_fix": "Before clearing a draft after 404/409, tell the user (a toast, or a sheet offering to copy the text), or keep the text as a recoverable note.",
    "evidence": "results/ui_offline.json offline_edit_after_lock_elsewhere: toasts [], local_draft_kept false (shots/offline-edits-dropped.png)."
  },
  {
    "id": "CHAOS-15",
    "severity": "P2",
    "title": "After signing in again (session expired mid-edit), unsynced drafts aren't synced until the app restarts",
    "file": "public/js/main.js",
    "line": 86,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_offline.py expiry` (runs `UPDATE sessions SET expires_at = 0` on the local D1 while the user is typing).",
    "suggested_fix": "Call syncDrafts() right after a successful sign-in.",
    "evidence": "results/ui_offline.json session_expiry_mid_edit: the sign-in screen is shown and the local copy is kept (good). After signing in, the Log says \"Not synced yet\", and server_after_open_and_leave is still the old statement."
  },
  {
    "id": "CHAOS-16",
    "severity": "P2",
    "title": "Chat: a question over the limit leaves a phantom bubble and an empty \"New chat\" thread, and after an upstream error the question is gone from the box",
    "file": "public/js/ask.js",
    "line": 100,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_inputs.py` (a 9000-char question) and `python3 audit/chaos/ui_offline.py chatupstream`.",
    "suggested_fix": "Check the length (8000 code points) before creating the thread or inserting the bubble, and remove the bubble on failure. Keep the question in the box until the reply starts.",
    "evidence": "results/ui_inputs.json chat_9000: toast \"Messages are limited to 8000 characters.\", bubbles_on_screen 1, threads_named_new_chat 1; ui_offline.json chat_upstream_ui: box '' after drop, 429 and 500."
  },
  {
    "id": "CHAOS-17",
    "severity": "P2",
    "title": "Restore from a backup shows no busy or progress state, so a second restore can start while the first is still running",
    "file": "public/js/wisdom.js",
    "line": 193,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. `python3 audit/chaos/ui_races.py restore`.",
    "suggested_fix": "Use busy() on #import-btn with a 'Restoring part n of m…' label, and ignore new picks while a restore runs.",
    "evidence": "results/ui_races.json restore_twice: import_button_disabled_while_running false (shots/restore-in-flight.png). The server held up: decisions_before 20 = decisions_after 20, with no duplicates."
  },
  {
    "id": "CHAOS-18",
    "severity": "P2",
    "title": "Reviews started early show \"Review due since <future date>\" in the Log",
    "file": "public/js/log.js",
    "line": 36,
    "repro_steps": "Server: `DEV_PORT=8704 FAKE_PORT=8714 ./scripts/dev-fresh.sh`, then replace the stock fake with the configurable one: `kill -- -$(head -1 /tmp/dl-dev-8704.pids); PORT=8714 setsid node audit/chaos/chaos-gemini.mjs &`. Lock a decision with a review date 3 months out, tap \"Review it now\", then open the Log.",
    "suggested_fix": "When review_date is later than today, show \"Reviewing early (due <date>)\".",
    "evidence": "shots/odd-titles-log.png: \"Review due since Mar 19, 2027\" on 2026-12-19."
  }
]
```
