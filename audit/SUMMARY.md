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

## Phase 1: findings
(filled in after the six reports)
