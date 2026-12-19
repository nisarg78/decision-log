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
