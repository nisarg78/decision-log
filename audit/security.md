# Security red-team audit: Decision Log v2

Auditor: `security-red-team`. Ports 8701 (app) / 8711 (Gemini stand-in). Read-only on the app; scratch in
`/tmp/security/`, reproduction assets in `audit/security/`.

## What I ran

- **Method:** the `agentic-council:threat-model` skill (STRIDE applied to each trust boundary; summary
  table below). Every finding was reproduced against a live `wrangler dev` server
  (`DEV_PORT=8701 FAKE_PORT=8711 ./scripts/dev-fresh.sh`) with curl, Python, local D1 queries and
  Playwright (Chrome, strict CSP, **no** `bypass_csp`), then turned into Vitest tests in the Workers runtime.
- **Hostile Gemini:** I stopped the stock fake on :8711 (my own process) and ran
  `audit/security/evil-gemini.mjs` in its place. Every string it returns is an XSS probe, streamed
  replies split tags and Markdown links across SSE chunks, model names in the model list carry HTML,
  and model ids containing `err` get an HTTP 400 whose message is HTML.
- **Reproduction assets (permanent quality):**
  - `audit/security/security.test.ts`: 23 Vitest tests. `[open SEC-xx]` tests assert the secure behaviour
    and **fail today** (14). `[holds]` tests pass today and guard against regressions (9).
    Run with `npx vitest run audit/security`. Result: `Tests 14 failed | 9 passed (23)`, and each failure
    is the expected one (`/tmp/security/vitest-result.txt`).
  - `audit/security/xss_render.py`: renders every user, import and AI-controlled field in the real app and
    scans for executed script and injected active elements. Run:
    `python3 audit/security/xss_render.py --base http://127.0.0.1:8701 --pass <pp> --out <dir>`.
    Result: exit 0 (`{"executed": [], "injected": [], "csp_blocks_inline": true}`), with 33 screenshots and a
    report in `/tmp/security/xss/`.
  - `audit/security/revoked_session_cache.py`: checks what stays in localStorage after the server
    revokes a session.
  - `audit/security/evil-gemini.mjs`: the hostile Gemini stand-in.
  - `audit/security/race_login.py`, `race_lock.py`, `mk_import.py`: the login-race, lock-race and
    hostile-import scripts referenced below (copies of the `/tmp/security/` versions I ran).
- **Couldn't run:** anything on real Cloudflare. That covers `CF-Connecting-IP` overwrite behaviour, how
  `_headers` applies at the edge, and HSTS on workers.dev. Production-only claims are in "Not confirmed".
- Server stopped at the end (`DEV_PORT=8701 ./scripts/dev-fresh.sh stop` plus my evil-gemini process).
  Ports 8701 and 8711 were checked down afterwards.

## STRIDE summary (threat-model skill)

Trust boundaries: (B1) iPhone browser ↔ Worker `/api/*`; (B2) static assets + service worker ↔
browser; (B3) Worker ↔ D1; (B4) Worker ↔ Gemini (untrusted output); (B5) backup file ↔ `/api/import`;
(B6) operator ↔ deployment secrets.

| STRIDE | Boundary | Threat | Rating | Result |
|---|---|---|---|---|
| Spoofing | B1 | Online passphrase guessing past throttle | High | **Open: SEC-01** |
| Spoofing | B6 | Published placeholder passphrase accepted | High (if it happens) | **Open: SEC-02** |
| Spoofing | B1 | Session fixation, forged or expired cookies, logout reuse | Medium | Holds |
| Spoofing | B1 | Stolen session survives passphrase rotation | Medium | **Open: SEC-06** |
| Tampering | B1 | CSRF on state-changing routes | Medium | Holds (SameSite=Strict + Origin check); defence-in-depth gap SEC-09 |
| Tampering | B5 | Import creates backdated or rewritten "locked" records | Medium | **Open: SEC-04, SEC-10** |
| Tampering | B3 | Lock bypass via races or API sequences | High | Holds (triggers) |
| Tampering | B4/B5 | XSS via Markdown, AI fields, import, toasts | High | Holds (escaping + CSP); cosmetic SEC-12 |
| Repudiation | all | No audit trail of imports or sign-ins (single user) | Low | Accepted (see residual) |
| Info disclosure | B1 | /api/health, errors, route names | Low | Holds |
| Info disclosure | B2 | Cached decisions left on the phone after revocation | Low | **Open: SEC-07** |
| DoS | B1 | Global sign-in lockout by a distributed attacker | Medium | **Open: SEC-03** |
| DoS | B3/B5 | Unbounded rows (login_attempts, settings), import 500s | Low–Med | **Open: SEC-05, SEC-08, SEC-11** |
| EoP | B4 | Redirect Gemini traffic (GEMINI_BASE_URL) or path-inject model ids | High | Holds (env-only, strict regex) |

---

## Findings (most severe first)

### SEC-01 · P0 · Login throttle is bypassed by concurrent requests (per-IP and global)
- **File:** `src/auth.ts:64-84` (read-modify-write in `recordFailure`) and `src/auth.ts:111-128`.
- **What:** the bucket is read, the passphrase is checked, and only then is the failure written, with
  no atomic increment and no reservation. N concurrent guesses all see the same "not locked" row, all get
  evaluated, and most increments are lost. The global counter has the same race, so the global cap gives
  no protection either. The README promises that wrong guesses are slowed; that only holds for sequential guessing.
- **Repro:**
  `python3 -I /tmp/security/race_login.py http://127.0.0.1:8701 198.51.100.9 80` four times (script
  copied into the test file's logic) printed `{401: 80}` each time. That is 320 evaluated guesses from one
  IP before its lock (limit 10). Afterwards D1 showed `ip:198.51.100.9 failures=10` and
  `global failures=31`. A 60-request burst from a fresh IP gave `{401: 60}` with only `failures=5` recorded.
  Sequential baseline: `401 ×10, then 429`.
  Vitest: `[open SEC-01]` gives `expected 40 to be less than or equal to 10` and `expected 3 to be 8`.
- **Real-world risk:** a strong 5–6-word passphrase still resists this (≥ 2^60). A human-chosen
  16-character passphrase does not. Per-IP buckets are full addresses, so an IPv6 /64 gives an attacker
  effectively unlimited buckets. That makes the global cap the real line of defence, and it races too.
- **Suggested fix:** make the attempt **reserve** a slot before checking the passphrase, atomically. Use
  one statement such as
  `INSERT INTO login_attempts(bucket,failures,window_start,locked_until) VALUES(?1,1,?2,0) ON CONFLICT(bucket) DO UPDATE SET failures = CASE WHEN ?2 - window_start < ?3 THEN failures + 1 ELSE 1 END, window_start = CASE WHEN ?2 - window_start < ?3 THEN window_start ELSE ?2 END RETURNING failures, locked_until`
  for the IP and the global bucket. Refuse if the returned count is over the limit, and decrement or
  delete on success. Bucket IPv6 by /64. Optionally add a Cloudflare WAF rate-limit rule on
  `/api/auth/login` (free plan allows one).
- **Evidence:** the outputs above; `audit/security/security.test.ts` (2 failing tests).

### SEC-02 · P1 · The published placeholder passphrases are accepted as real secrets
- **File:** `src/auth.ts:101-108`; `.dev.vars.example:2`; `README.md:38`.
- **What:** the only check is `length >= 16`. `use-a-long-random-passphrase-here` (33 chars, in
  `.dev.vars.example`, which is committed) and the README's example `copper-lantern-brisk-oatmeal-harbor`
  (35 chars) are both public. If either is deployed (`wrangler secret bulk .dev.vars`, copy-paste from the
  README), anyone can sign in. The local server signs in with the placeholder today (HTTP 200, cookie set).
- **Severity reasoning:** it takes an operator mistake, but the result is full read/write access to a
  private journal and the Gemini key, at no cost to the attacker. It is cheap to prevent. P1.
- **Repro:** Vitest `[open SEC-02]` runs `worker.fetch` with `APP_PASSPHRASE` set to each placeholder and
  gets `expected 200 to be 503`.
- **Suggested fix:** keep a deny-list (the two strings above, plus anything containing `passphrase-here`,
  `your-`, `change-me`). Return `503 not_configured` with a clear message. Optionally require ≥ 3 distinct
  words or ≥ 20 chars.
- **Evidence:** `audit/security/security.test.ts` (2 failing tests); curl login with the placeholder returned
  `Set-Cookie: dl_session=…` (transcript in the intro run).

### SEC-03 · P1 · Anyone can keep the owner from signing in (global lockout, fixed window re-locks on one guess)
- **File:** `src/auth.ts:76` and `src/auth.ts:120-122`.
- **What:** 100 failures in an hour from ≥ 10 IPs lock sign-in for **everyone**, including the owner with
  the right passphrase. The global window is fixed, not sliding. Once the cooldown ends, `failures` is still
  ≥ 100 inside the same 60-minute window, so a **single** wrong guess re-locks for another 15 minutes. One
  request per 15 minutes keeps the owner out after the first burst. Existing 180-day sessions keep working,
  which limits the impact to new devices and re-sign-ins.
- **Repro:** 9 wrong guesses each from spoofed `192.0.2.1..12` (local only) gave the first 429 at request 70
  (the per-IP limit had been reached first). Then
  `curl -X POST /api/auth/login -H 'CF-Connecting-IP: 100.64.0.1' -d '{"passphrase":"<correct>"}'` returned
  `{"error":"Sign-in is paused for a few minutes after many failed attempts.","code":"too_many_attempts"}`.
  Vitest `[open SEC-03]`: global row at failures=100 with an expired cooldown, one wrong guess, then the
  owner gets `expected 429 to be 200`.
- **Suggested fix:** reset `failures` when a cooldown starts (`failures = 0, window_start = now`), so each
  lock needs a fresh 100. Exempt known devices from the global lock: set a long-lived, signed `dl_device`
  cookie on successful sign-in, and when the global bucket is locked still evaluate requests that carry
  it. Per-IP limits still apply.
- **Evidence:** outputs above; `audit/security/security.test.ts`.

### SEC-04 · P1 · Import can create "locked" decisions with any locked_at (backdated, future, garbage)
- **File:** `src/export.ts:189-192` (only checks `str(d.locked_at)`) and `src/export.ts:247-249`.
- **What:** the brief's core guarantee is that the server sets the lock timestamp. An imported decision can
  carry any `locked_at`: `1999-01-01T00:00:00Z`, `2999-01-01T00:00:00Z`, a locked_at after its own
  review date, or the string `<img src=x onerror=alert(1)>`. The same applies to `completed_at` and
  `created_at`. Anyone with the session (or the owner, to fool themself) can write Phase 1 in hindsight and
  make it look like it was committed before the outcome. Triggers can't tell. Rendering stays safe (escaped),
  but the date shows as "Invalid Date".
- **Repro:** `python3 -I /tmp/security/mk_import.py > imp1.json` (decisions "backdated-locked",
  "garbage-locked_at", "future-locked_at"), then `POST /api/import`, then D1:
  `{"title": "backdated-locked", "status": "LOCKED", "locked_at": "1999-01-01T00:00:00Z"}`,
  `{"title": "garbage-locked_at …", "locked_at": "<img src=x onerror=alert(1)>"}`,
  `{"title": "future-locked_at", "locked_at": "2999-01-01T00:00:00Z"}`.
  Vitest `[open SEC-04]` gives `expected 3 to be +0`.
- **Suggested fix:** validate each timestamp as ISO-8601 with `created_at ≤ locked_at ≤ now` and
  `locked_at < review_date`, `locked_at ≤ completed_at ≤ now`. Add `imported_at` (or `origin='import'`)
  to the row and show "Restored from backup, lock time not verified by this server" on the record. For
  verifiable restores, have export include an HMAC (keyed by a server secret) over each locked decision
  and mark restored records as verified only when the HMAC checks out.
- **Evidence:** D1 rows above; `audit/security/security.test.ts`.

### SEC-05 · P1 · Import trusts audit, triage, challenge, category and wisdom JSON: object values 500 a whole batch; malformed audits crash the Audit tab
- **File:** `src/export.ts:196-205` (spreads the raw object), `src/export.ts:231,236-237,267-274`;
  crash site `public/js/decision.js:699`.
- **What:** `validateDecision` checks Phase 1 and Phase 2 but not `audit`, `triage`, `challenge`,
  `category`, `wisdom_rule` or `wisdom_category`. Gemini output gets `parseAudit` and `parseTriage`; imports
  skip them. (a) A non-string `category` or `wisdom_rule` makes D1 throw `D1_TYPE_ERROR`, so the request
  returns 500 and the whole batch of up to 20 decisions is rolled back. The app's restore then stops
  ("Restore stopped: Something went wrong on the server."). (b) An audit without `key_lessons` (older or
  newer export, hand edit) is stored, and the Audit tab crashes with "Cannot read properties of undefined
  (reading 'length')". (c) An unknown `quadrant` or `resulting_flag` renders as "Mixed" plus an empty
  warning box.
- **Repro:** `curl -X POST /api/import --data-binary @/tmp/security/imp_category-object.json` returns
  `{"error":"Something went wrong on the server.","code":"internal"}`, and wrangler logs
  `D1_TYPE_ERROR: Type 'object' not supported`. Same for `imp_bad-wisdom-type.json`. Screenshot of the crash:
  `/tmp/security/xss/audit-9a532d50.png`. Vitest `[open SEC-05]` gives `expected 500 to be 200` and
  `expected false to be true`.
- **Suggested fix:** run imported `audit` through `parseAudit` (drop it if it throws), `triage` through
  `parseTriage`, and `challenge` through `parseChallenge`. Coerce `category` and `wisdom_*` with
  `typeof === "string" ? s(v, 600) : null`. Make the UI defensive too (`(a.key_lessons ?? [])`).
- **Evidence:** as above.

### SEC-06 · P1 · Changing the passphrase does not sign out existing sessions; there is no "sign out everywhere"
- **File:** `src/auth.ts:147-163` (sessions aren't bound to the passphrase); README has no revocation advice.
- **What:** the obvious response to a lost or stolen phone, or a leaked passphrase, is to rotate
  `APP_PASSPHRASE`. Every existing 180-day, self-extending session stays valid, so the thief keeps access
  indefinitely while the phone is used at least once a day.
- **Repro:** Vitest `[open SEC-06]`: sign in, call `worker.fetch` with a different `APP_PASSPHRASE` and the
  old cookie, get `expected 200 to be 401`.
- **Suggested fix:** store `passphrase_fingerprint = sha256("v1:" + APP_PASSPHRASE)` (or its first 16 hex
  chars) on each session and reject sessions whose fingerprint doesn't match the current secret. Add a
  "Sign out all devices" button (`DELETE FROM sessions`) and a README line ("rotate the passphrase to sign
  out every device"). Consider an absolute session cap (for example 365 days).
- **Evidence:** `audit/security/security.test.ts`.

### SEC-07 · P2 · After the server revokes a session, the phone keeps every cached decision in localStorage
- **File:** `public/js/main.js:130-133` (the `signed-out` handler only clears `signed_in`); `public/js/store.js:72`
  (`clearAll` runs only on the explicit Sign out button).
- **What:** after a 401 `signed_out` (session expired, deleted, or revoked per SEC-06's fix), `dl:list`
  stays in localStorage. It is the full decision list, private ones included, with Phase 1 text, plus
  `dl:settings`. On a shared or lost device, revoking server-side doesn't remove the data at rest.
- **Repro:** `python3 audit/security/revoked_session_cache.py --base http://127.0.0.1:8701 --pass <pp> --state /tmp/dl-state-8701`
  gives `keys_after_revocation: 2`, `sample_after: ["dl:settings = …", "dl:list = [{\"id\":\"6184fdfb-…\",\"title\":\"live-audit …"]`.
- **Suggested fix:** on the server's `signed_out` response, clear cached decisions and settings but keep
  unsynced drafts and reflections (the user's own unsent work) under a "you were signed out; N unsynced
  drafts kept" message. Or clear everything after the user confirms.
- **Evidence:** script output above.

### SEC-08 · P2 · login_attempts grows by one row per attacking IP and is never pruned; expired sessions are pruned only on sign-in
- **File:** `src/auth.ts:135-136` (only the signing-in IP's bucket and expired sessions are deleted, and only on success).
- **What:** every distinct IP that fails once leaves a permanent row. A distributed attacker (IPv6 makes
  this free) can grow the table without bound. If the owner never signs in again, expired sessions never go.
- **Repro:** after the throttling tests the local DB had 16 `login_attempts` rows
  (`SELECT count(*) FROM login_attempts` gave `{"rows": 16}`). Vitest `[open SEC-08]`: 50 stale rows, a
  successful login, then `expected 50 to be +0`.
- **Suggested fix:** in `login()` (both paths) or a daily Cron Trigger, run
  `DELETE FROM login_attempts WHERE locked_until < ?now AND window_start < ?now - PER_IP_WINDOW_MS AND bucket <> 'global'`
  and `DELETE FROM sessions WHERE expires_at < ?now`.
- **Evidence:** `audit/security/security.test.ts`.

### SEC-09 · P2 · Same-origin check accepts a missing Origin, ignores Sec-Fetch-Site, and any Content-Type
- **File:** `src/auth.ts:174-180`; `src/http.ts:287-293`.
- **What:** `Origin: null`, foreign origins and look-alikes are refused (403), but a request **without**
  Origin passes, even with `Sec-Fetch-Site: cross-site`. Bodies sent as `text/plain` (a CORS "simple"
  request) are parsed as JSON. **Exploitability from a browser today: not exploitable.** Current
  Chrome, Safari and Firefox send `Origin` on every cross-site POST, PUT and DELETE (fetch and forms), and
  the cookie is `SameSite=Strict`, so it isn't attached cross-site anyway. This is a missing second layer,
  not an open hole. It would matter if the cookie ever moved to `Lax`/`None`, or with an old WebView.
- **Repro:** `curl -X POST /api/decisions -H 'Cookie: …' -H 'Sec-Fetch-Site: cross-site' -H 'Content-Type: text/plain' -d '{"title":"csrf-sfs"}'`
  returns `201`. The matrix with `Origin: null`, `https://evil.example` and `http://127.0.0.1:8701.evil.com`
  returned `403` each. Vitest `[open SEC-09]` gives `expected 201 to be 403`.
- **Suggested fix:** for non-GET/HEAD, refuse when `Sec-Fetch-Site` is present and not `same-origin`
  (or `none`), and refuse when both `Origin` and `Sec-Fetch-Site` are missing. Require
  `Content-Type: application/json` on JSON routes (return 415 otherwise).
- **Evidence:** curl outputs above.

### SEC-10 · P2 · Loose id validation lets import create a case-variant "twin" of a locked decision (and ids like 36 hyphens)
- **File:** `src/export.ts:175` and `src/decisions.ts:267` (`[0-9a-fA-F-]{36}`).
- **What:** the existing-id check is case-sensitive, so `A797D177-…` is imported next to `a797d177-…` as a
  separate COMPLETED decision with rewritten content. Both are reachable (`GET /api/decisions/<UPPER>` returns
  200). This contradicts the spirit of README line 130 ("can't change a locked record"). `------------------------------------`
  is also accepted as an id.
- **Repro:** `/tmp/security/imp_exist.json` gives `skipped: already exists` for the exact id and
  `imported: 1` for the uppercase twin. D1 shows two rows with the same id, different case. Vitest
  `[open SEC-10]` gives `expected 1 to be +0`.
- **Suggested fix:** validate with a real UUID regex
  (`/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/`) after `.toLowerCase()`, in import and in
  routes. Optionally add `COLLATE NOCASE` or a lowercase CHECK to `decisions.id` in a new migration.
- **Evidence:** outputs above.

### SEC-11 · P2 · Import bypasses the API's input limits (arbitrary settings keys, unbounded rows, non-UUID chat ids, oversize messages)
- **File:** `src/export.ts:378-387` (settings), `src/export.ts:335-374` (threads and messages), `src/export.ts:203` (description).
- **What:** any `settings` key is stored (`GEMINI_BASE_URL`, `junk-*`). It has no effect (`loadSettings`
  ignores unknown keys, and `GEMINI_BASE_URL` is env-only), but 3,000 rows × 1 KB went in with one request
  and no cap. Chat thread ids aren't validated: thread `t-1` was imported, appears in the thread list, and
  can't be opened or deleted (`DELETE /api/chat/threads/t-1` gives 404 "No such API route"). An imported
  message of 900,000 characters was accepted (the API limit is 8,000). `description` has no length cap.
  Only reachable when signed in.
- **Repro:** `imp_flood.json` returned 200 and `SELECT count(*) FROM settings` gave 3004; `big_msg.json`
  returned `chat_messages: 1`. Vitest `[open SEC-11]` gives `expected 30 to be +0`.
- **Suggested fix:** allow-list settings keys (`ai_enabled`, `default_tier`, `model_overrides`) and
  validate their values with the same code as `PUT /api/settings`. Cap `settings.length` and
  `chat_threads.length`. Require UUID ids for threads and messages. Apply `MAX_MESSAGE`, `MAX_TEXT` and
  `MAX_TITLE` to imported content.
- **Evidence:** outputs above.

### SEC-12 · P2 · markdown.js applies bold, italic and code formatting inside link URLs (broken hrefs; fragile)
- **File:** `public/js/markdown.js:13-18`.
- **What:** the link substitution runs before the emphasis and code substitutions, so those rewrite inside
  `href`. Gemini text `[x](https://ok.example/**y**)` renders `href="https://ok.example/<strong>y</strong>"`,
  and `` [a](https://e.example/`c`) `` renders `href="https://e.example/<code>c</code>"`. **Not exploitable
  today:** `"` is always escaped first, so no attribute breakout. Real URLs with `_x_` or `**` get mangled,
  though, and any later change to these regexes could turn this into an attribute injection.
- **Repro:** `/tmp/security/xss/report.json`, `pages["ask-stream-live"].links`, shows those hrefs.
  Vitest `[open SEC-12]` gives `expected 'href="https://e.example/<strong>y</st…' not to match /<|\u0000/`.
- **Suggested fix:** pull links out into placeholders the same way code spans are (replace with `\u0001N\u0001`
  before emphasis, restore after), and build the `<a>` with `esc()`-ed URL and text.
- **Evidence:** as above.

### SEC-13 · P2 · Worker (/api) responses lack CSP / frame-ancestors / HSTS; 204 responses lack nosniff and Referrer-Policy
- **File:** `src/http.ts:253-258`; `src/decisions.ts:202`.
- **What:** `/api/*` responses carry `nosniff`, `no-referrer`, `no-store` and `X-Robots-Tag`, but no
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` and no
  `Strict-Transport-Security`. The DELETE-draft 204 sends only `Cache-Control` and `X-Robots-Tag`. JSON
  with `nosniff` is low risk; the export responses (`text/markdown`, attachment) and any future HTML error
  page would benefit. HSTS matters on a custom domain (workers.dev is covered by the `.dev` HSTS preload).
- **Repro:** `curl -sD- -o/dev/null -X DELETE /api/decisions/<id>` gives `HTTP/1.1 204`,
  `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow` (nothing else). `curl -sD- /api/health`
  shows no CSP. Static `/` does carry the full CSP and Permissions-Policy.
- **Suggested fix:** add `"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"`,
  `"Strict-Transport-Security": "max-age=31536000"` and `Permissions-Policy` to `SECURITY_HEADERS`, and use
  `SECURITY_HEADERS` in the 204 in `decisions.ts:202`.
- **Evidence:** curl outputs above.

### SEC-14 · P2 · Markdown export writes raw HTML from decisions, Gemini replies and imports
- **File:** `src/export.ts:88-90` (`mdEscape` only normalises newlines).
- **What:** the `.md` download contains `<img src=x onerror=…>` exactly as stored (6 occurrences in my
  export). It is safe in this app (served as an attachment, `nosniff`), but Markdown viewers that render
  inline HTML (some note apps, static-site generators) would run it. Gemini chat replies are the realistic
  source.
- **Repro:** `curl -s "/api/export?format=md" -H 'Cookie: …' -o export.md; grep -c onerror export.md` gives `6`.
- **Suggested fix:** escape `<`, `>` and `&` in user and AI text in `mdEscape` (or wrap free text in
  blockquote and escape), so the export is inert in any renderer.
- **Evidence:** `/tmp/security/export.md`.

---

## Passed checks (held up under attack)

- **Wrong passphrase:** 401 `wrong_passphrase`, no cookie; non-string or array passphrase gives 401; a 5 MB
  passphrase gives 401 in 50 ms (no crash); bad JSON gives 400 and isn't counted.
- **Sequential throttling:** 10 × 401 then 429; the cooldown slides (existing test); success clears the IP bucket.
- **Cookie flags:** `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=15552000`; token is 43 chars from
  32 random bytes; only its SHA-256 is stored.
- **Session fixation:** an attacker-chosen `dl_session` is never valid, and login always issues a fresh
  token (Vitest `[holds]`).
- **Expired session** (`expires_at` set in the past in D1) gives `authenticated:false` and 401 on API routes.
- **Logout** deletes the row server-side; the old cookie gets 401 afterwards. Cross-origin logout gets 403.
- **Duplicate or quoted cookies** (`dl_session=bogus; dl_session=<valid>`, `"<valid>"`) aren't accepted.
- **CSRF:** `Origin: null`, `https://evil.example`, `http://127.0.0.1:8701.evil.com` and
  `http://localhost:8701` all get 403; SameSite=Strict blocks cross-site cookies.
- **Route-name leaks:** signed-out `GET /api/nope`, `DELETE /api/settings` and `GET /api/decisions` all return
  the same `401 signed_out`. 404 and 405 only appear when signed in.
- **/api/health** returns only `{ok, version, database}`. Internal errors give a generic 500 (D1 details only
  in server logs). Trigger messages are user-facing text.
- **GEMINI_BASE_URL** is read only from `env` (`src/gemini.ts:215`). `PUT /api/settings` with
  `GEMINI_BASE_URL` or `gemini_base_url` is ignored. An imported `GEMINI_BASE_URL` row is stored but never
  read (SEC-11 covers the junk row).
- **Model ids:** `../../x`, `a/../../b`, `gemini?key=1`, `gemini%2F..`, `gemini#x`, `gemini:x`,
  uppercase, HTML and >81 chars are all refused with 400. Imported `model_overrides` with traversal or
  query values are filtered out at load (`fast`/`deep` fell back to defaults; a valid `balanced` was kept).
  Ids are path-safe (no `/`, `?`, `%`, `#`).
- **SQL injection:** every query uses bound parameters. The only interpolated SQL is the table name and
  `?N` placeholders in `existingIds` (`src/export.ts:287`), both constants. Hostile strings
  (`'`, `"`, `<…>`) round-tripped intact.
- **Lock triggers vs import:** existing ids are never overwritten (`already exists (left unchanged)`).
  `status: "ARCHIVED"` is skipped (`unknown status`). Imported decisions walk the legal path, so the
  triggers stay in force.
- **Lock triggers vs races:** `audit/security`-style race (`/tmp/security/race_lock.py`, 8 trials × 2 locks
  + 4 PUT draft) was always consistent. Exactly one lock succeeded. A PUT that passed `requireStatus` before
  the lock was stopped by the trigger (`"Phase 1 is locked and can no longer be changed"`, trial 6). No
  hindsight edit landed after a lock.
- **X-Local-Date:** trusted only within ±1 day of UTC. `+2 days`, `2026-02-30`, `9999-12-31`, empty and
  garbage values are ignored. The worst case (lock with review date = UTC today when local date = yesterday;
  promote one day early) matches the documented time-zone allowance and "Review it now" already exists, so
  not a finding.
- **XSS (real Chrome, strict CSP, no bypass):** 33 screens were rendered (log, every hostile decision
  including tampered imports, Original/Reflect/Audit tabs, Wisdom, Ask list, imported thread, live
  streamed reply, Quick Dump draft, triage, challenge, live audit, Settings model list, Gemini HTML error,
  reflected model-id error toast, coach error toast). **0 executed scripts, 0 dialogs, 0 injected active
  elements**. Every probe rendered as text (e.g. `/tmp/security/xss/ask-stream-live.png`,
  `/tmp/security/xss/audit-7ffbaa2c.png`). Tags split across SSE chunks are safe because the client
  re-renders the whole accumulated text through `renderMarkdown`.
- **CSP probe:** injected `<img onerror>`, an inline `<script>` and a clicked `javascript:` link were all
  blocked (`script-src-attr inline`, `script-src-elem inline` violations; no globals set). `_headers` CSP
  is present on `/`, `/sw.js` and static 404s.
- **Links:** every rendered Markdown link is `http(s)` only with `target=_blank rel="noopener noreferrer"`.
  `javascript:` and `data:` links render as plain text.
- **Service worker:** never intercepts non-GET, cross-origin or `/api/*` requests. Scope is `/`. The cache
  key ignores query strings, so no API data is cached.
- **Export endpoint:** `Content-Disposition: attachment; filename="decision-log-YYYY-MM-DD.json|md"` (no
  user input in the filename), `no-store`, `nosniff`. Unknown `format` gives 400. GET export needs the
  SameSite=Strict cookie, so a cross-site page can't read or trigger it.
- **Secret scan** (all files outside node_modules, .wrangler, .git and audit, plus full `git log -p`):
  no API keys (`AIza…`), private keys, tokens or real passphrases. Matches, all false positives:
  `vitest.config.ts:17-18` and `test/helpers.ts:3` (test-only passphrase and `test-key`);
  `.dev.vars.example:2` (placeholder, but see **SEC-02**); `scripts/dev-fresh.sh:36` (`fake-local-key`
  for the local fake); `README.md:84` and `scripts/check-gemini.mjs:4-5` (`paste-your-key` / `your-key`
  placeholders); `src/auth.ts:132-166` (variable names). `.dev.vars` is git-ignored and not tracked
  (`git ls-files` lists only `.dev.vars.example`).

## Not confirmed / production-only

- **`CF-Connecting-IP` spoofing:** locally it is fully spoofable (each spoofed value got its own bucket:
  `ip:203.0.113.1..3`). On Cloudflare's edge the header is set by Cloudflare and client-supplied values are
  overwritten. I couldn't verify that here. If the Worker is ever put behind another proxy, the throttle keys
  become attacker-controlled. The `"unknown"` fallback would put all header-less clients in one bucket.
- Whether `_headers` applies to `env.ASSETS.fetch` responses at the edge (it does locally).
- A local `wrangler dev` quirk: `Origin: HTTP://127.0.0.1:8701` (uppercase scheme) was accepted (201). This
  is most likely wrangler normalising the header; `new URL().origin` comparison in the code is exact. Not
  reproducible as a code bug, so not reported.

## Residual risks (accepted)

- No audit log of sign-ins or imports. For a single-user journal this is acceptable; monitor via Workers
  observability (already enabled) for 401/429 spikes on `/api/auth/login`.
- localStorage holds decisions in plaintext on the phone (offline-first design). Rely on the iOS device
  passcode; SEC-07 limits exposure after sign-out or revocation.
- Imported lock timestamps can't be proven authentic without signing exports (SEC-04 fix option).

```json
[
  {"id": "SEC-01", "severity": "P0", "title": "Login throttle is bypassed by concurrent requests (per-IP and global)", "file": "src/auth.ts", "line": 64, "repro_steps": "Start dev server on :8701. python3 -I /tmp/security/race_login.py http://127.0.0.1:8701 198.51.100.9 80 (x4) -> {401: 80} each time = 320 evaluated guesses from one IP; D1 then shows ip bucket failures=10, global failures=31. Vitest: npx vitest run audit/security -> [open SEC-01] 'expected 40 to be less than or equal to 10', 'expected 3 to be 8'.", "suggested_fix": "Reserve the attempt atomically before checking the passphrase: one INSERT ... ON CONFLICT DO UPDATE SET failures = failures + 1 ... RETURNING failures, locked_until for the IP and global buckets; refuse when over the limit; clear on success. Bucket IPv6 by /64. Optionally add a Cloudflare rate-limit rule on /api/auth/login.", "evidence": "Burst outputs {401: 60}/{401: 80} vs sequential '401 x10 then 429'; audit/security/security.test.ts (2 failing tests)."},
  {"id": "SEC-02", "severity": "P1", "title": "The published placeholder passphrases are accepted as real secrets", "file": "src/auth.ts", "line": 102, "repro_steps": "Vitest [open SEC-02]: worker.fetch POST /api/auth/login with APP_PASSPHRASE set to 'use-a-long-random-passphrase-here' (.dev.vars.example) or 'copper-lantern-brisk-oatmeal-harbor' (README) and the same passphrase in the body -> 200 + session cookie (expected 503). Local server signs in with the placeholder.", "suggested_fix": "Deny-list known placeholders (both strings, anything containing 'passphrase-here', 'your-', 'change-me') and return 503 not_configured; optionally require >= 20 chars or >= 3 words.", "evidence": "audit/security/security.test.ts: 'expected 200 to be 503' (2 tests); curl login with placeholder returned Set-Cookie dl_session=..."},
  {"id": "SEC-03", "severity": "P1", "title": "Anyone can keep the owner from signing in (global lockout; fixed window re-locks on one guess)", "file": "src/auth.ts", "line": 76, "repro_steps": "Send 9 wrong guesses each from CF-Connecting-IP 192.0.2.1..12 (local spoof) -> global failures=100, locked. Then POST /api/auth/login with the correct passphrase from 100.64.0.1 -> 429 'Sign-in is paused...'. Vitest [open SEC-03]: global row failures=100 with expired cooldown + one wrong guess -> owner gets 429 (expected 200).", "suggested_fix": "Reset failures/window_start when a cooldown starts so each lock needs a fresh 100 failures; exempt known devices (signed long-lived dl_device cookie set at sign-in) from the global lock while keeping per-IP limits.", "evidence": "curl output {\"code\":\"too_many_attempts\"} for the correct passphrase; audit/security/security.test.ts."},
  {"id": "SEC-04", "severity": "P1", "title": "Import can create locked decisions with any locked_at (backdated, future, garbage)", "file": "src/export.ts", "line": 189, "repro_steps": "python3 -I /tmp/security/mk_import.py > imp1.json; POST /api/import with the 'good' subset -> D1 rows: locked_at '1999-01-01T00:00:00Z', '2999-01-01T00:00:00Z', '<img src=x onerror=alert(1)>' all status LOCKED. Vitest [open SEC-04] -> 'expected 3 to be +0'.", "suggested_fix": "Validate ISO timestamps and ordering (created_at <= locked_at <= now, locked_at < review_date, locked_at <= completed_at <= now); mark imported rows (imported_at/origin) and show 'lock time not verified'; optionally HMAC-sign locked decisions in exports.", "evidence": "D1 query output in report; audit/security/security.test.ts."},
  {"id": "SEC-05", "severity": "P1", "title": "Import trusts audit/triage/challenge/category/wisdom JSON: object values 500 a whole batch; malformed audits crash the Audit tab", "file": "src/export.ts", "line": 196, "repro_steps": "POST /api/import with a decision whose category is {\"a\":1} or wisdom_rule is an object -> 500 internal (D1_TYPE_ERROR), whole batch rolled back. Import a COMPLETED decision with audit {quadrant:'earned_win'} (no key_lessons) and open #/d/<id>/audit -> 'Cannot read properties of undefined (reading 'length')'. Vitest [open SEC-05] -> 'expected 500 to be 200', 'expected false to be true'.", "suggested_fix": "Run imported audit/triage/challenge through parseAudit/parseTriage/parseChallenge (drop on failure); coerce category and wisdom_* to bounded strings or null; make decision.js:699 defensive ((a.key_lessons ?? [])).", "evidence": "/tmp/security/xss/audit-9a532d50.png; wrangler log 'D1_TYPE_ERROR: Type object not supported'; audit/security/security.test.ts."},
  {"id": "SEC-06", "severity": "P1", "title": "Changing the passphrase does not sign out existing sessions; no 'sign out everywhere'", "file": "src/auth.ts", "line": 147, "repro_steps": "Vitest [open SEC-06]: sign in, then worker.fetch GET /api/decisions with the old cookie and a different APP_PASSPHRASE -> 200 (expected 401).", "suggested_fix": "Store a passphrase fingerprint (sha256 of a versioned secret) on each session and reject mismatches; add a 'Sign out all devices' action (DELETE FROM sessions) and README guidance; consider an absolute session lifetime cap.", "evidence": "audit/security/security.test.ts: 'expected 200 to be 401'."},
  {"id": "SEC-07", "severity": "P2", "title": "After server-side session revocation, cached decisions (incl. private) stay in localStorage", "file": "public/js/main.js", "line": 130, "repro_steps": "python3 audit/security/revoked_session_cache.py --base http://127.0.0.1:8701 --pass <pp> --state /tmp/dl-state-8701 -> after DELETE FROM sessions and reload, sign-in screen shows but localStorage still holds dl:list (full decisions) and dl:settings.", "suggested_fix": "On a signed_out API response, clear cached decisions and settings (keep unsynced drafts/reflections with a notice, or ask before clearing).", "evidence": "Script output: keys_after_revocation=2, sample 'dl:list = [{\"id\":\"6184fdfb-...'."},
  {"id": "SEC-08", "severity": "P2", "title": "login_attempts grows one row per attacking IP and is never pruned; expired sessions pruned only on sign-in", "file": "src/auth.ts", "line": 135, "repro_steps": "Fail one login each from many IPs -> one permanent row each (16 rows after my tests). Vitest [open SEC-08]: 50 stale rows + successful login -> 'expected 50 to be +0'.", "suggested_fix": "Prune stale buckets (locked_until < now AND window_start < now - window, bucket <> 'global') and expired sessions on every login attempt or in a daily Cron Trigger.", "evidence": "D1 count output; audit/security/security.test.ts."},
  {"id": "SEC-09", "severity": "P2", "title": "Same-origin check accepts a missing Origin, ignores Sec-Fetch-Site, accepts any Content-Type", "file": "src/auth.ts", "line": 174, "repro_steps": "curl -X POST http://127.0.0.1:8701/api/decisions -H 'Cookie: dl_session=<t>' -H 'Sec-Fetch-Site: cross-site' -H 'Content-Type: text/plain' -d '{\"title\":\"x\"}' -> 201. Not exploitable from current browsers (they send Origin on cross-site POST; cookie is SameSite=Strict); defence-in-depth gap.", "suggested_fix": "For non-GET/HEAD: refuse when Sec-Fetch-Site is present and not same-origin/none, and when both Origin and Sec-Fetch-Site are absent; require Content-Type application/json (415 otherwise).", "evidence": "curl matrix (null/foreign origins 403, missing Origin 201); audit/security/security.test.ts 'expected 201 to be 403'."},
  {"id": "SEC-10", "severity": "P2", "title": "Loose id validation lets import create a case-variant twin of a locked decision", "file": "src/export.ts", "line": 175, "repro_steps": "Import decision id X, then import id X.toUpperCase() with rewritten title/status -> second row created (D1 shows a797d177-... LOCKED and A797D177-... COMPLETED 'UPPERCASE TWIN'); GET /api/decisions/<UPPER> -> 200. 36 hyphens is also accepted as an id. Vitest [open SEC-10] -> 'expected 1 to be +0'.", "suggested_fix": "Validate ids with a strict lowercase UUID regex after toLowerCase() in import and routes; optionally a lowercase CHECK / NOCASE on decisions.id in a new migration.", "evidence": "D1 output in report; audit/security/security.test.ts."},
  {"id": "SEC-11", "severity": "P2", "title": "Import bypasses API input limits (arbitrary settings keys, unbounded rows, non-UUID chat ids, oversize messages)", "file": "src/export.ts", "line": 378, "repro_steps": "POST /api/import with 3000 settings rows of 1 KB -> 200, settings count 3004; thread id 't-1' imported, listed, DELETE /api/chat/threads/t-1 -> 404; a 900,000-char message imported (API limit 8,000). Vitest [open SEC-11] -> 'expected 30 to be +0'.", "suggested_fix": "Allow-list settings keys and validate values like PUT /api/settings; cap settings and thread counts; require UUID thread/message ids; apply MAX_MESSAGE/MAX_TEXT/MAX_TITLE to imported text.", "evidence": "curl outputs in report; audit/security/security.test.ts."},
  {"id": "SEC-12", "severity": "P2", "title": "markdown.js applies bold/italic/code formatting inside link URLs (broken hrefs; fragile)", "file": "public/js/markdown.js", "line": 13, "repro_steps": "Gemini reply '[x](https://ok.example/**y**)' renders href=\"https://ok.example/<strong>y</strong>\"; '[a](https://e.example/`c`)' renders href with <code>. No quote breakout (\" escaped). Vitest [open SEC-12].", "suggested_fix": "Replace links with placeholders before emphasis/code substitution (as done for code spans) and build <a> from esc()-ed URL and text afterwards.", "evidence": "/tmp/security/xss/report.json pages['ask-stream-live'].links; audit/security/security.test.ts."},
  {"id": "SEC-13", "severity": "P2", "title": "Worker (/api) responses lack CSP/frame-ancestors/HSTS; 204 responses lack nosniff and Referrer-Policy", "file": "src/http.ts", "line": 253, "repro_steps": "curl -sD- -o/dev/null -X DELETE http://127.0.0.1:8701/api/decisions/<draft id> -H cookie -H origin -> 204 with only Cache-Control and X-Robots-Tag; curl -sD- /api/health shows no Content-Security-Policy.", "suggested_fix": "Add Content-Security-Policy: default-src 'none'; frame-ancestors 'none', Strict-Transport-Security and Permissions-Policy to SECURITY_HEADERS and use SECURITY_HEADERS on the 204 in src/decisions.ts:202.", "evidence": "curl header dumps in report."},
  {"id": "SEC-14", "severity": "P2", "title": "Markdown export writes raw HTML from decisions, Gemini replies and imports", "file": "src/export.ts", "line": 88, "repro_steps": "curl -s 'http://127.0.0.1:8701/api/export?format=md' -H cookie -o export.md; grep -c onerror export.md -> 6 (raw <img src=x onerror=...> lines).", "suggested_fix": "Escape <, > and & in mdEscape (or fence/blockquote free text) so the export is inert in Markdown viewers that render inline HTML.", "evidence": "/tmp/security/export.md."}
]
```
