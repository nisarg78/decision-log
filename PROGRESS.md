# Progress log (append-only)

## Task 1: Worker skeleton (passing)
- Worker + static assets (`run_worker_first: ["/api/*"]`), D1 binding `DB`, noindex everywhere, strict CSP in `public/_headers`.
- Decision: README will have the user create D1 explicitly (auto-provisioning + `migrations apply --remote` before first deploy is undocumented).
- UNVERIFIED: real deploy to the user's Cloudflare account.
