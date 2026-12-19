# Progress log (append-only)

## Task 1: Worker skeleton (passing)
- Worker + static assets (`run_worker_first: ["/api/*"]`), D1 binding `DB`, noindex everywhere, strict CSP in `public/_headers`.
- Decision: README will have the user create D1 explicitly (auto-provisioning + `migrations apply --remote` before first deploy is undocumented).
- UNVERIFIED: real deploy to the user's Cloudflare account.

## Task 2: D1 schema and lock triggers (passing)
- `migrations/0001_init.sql`: decisions (+ `is_private`, `embedding_model`), settings, sessions, login_attempts, chat_threads, chat_messages; 6 indexes.
- New trigger: private decisions can never hold an embedding (DB-level privacy guarantee).
- Tests run in workerd via `@cloudflare/vitest-plugin` (the old `vitest-pool-workers` package is deprecated). Mutation check confirmed tests catch a missing trigger.
