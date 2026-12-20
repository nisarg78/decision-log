#!/usr/bin/env node
// ReDoS guard for the chat Markdown renderer, run in plain Node (V8 without the linear-time
// fallback that workerd enables, closer to Safari, where this code actually runs).
// Fails if any pathological input takes more than LIMIT_MS. Run: node scripts/redos-check.mjs
import { renderMarkdown } from "../public/js/markdown.js";

const LIMIT_MS = 150;
const N = 100_000;
const cases = {
  "[ run": "[".repeat(N),
  "* run": "*".repeat(N),
  "_ run": "_".repeat(N),
  "` run": "`".repeat(N),
  "half-open links": "[a](http://x".repeat(N / 10),
  "unclosed bold": "**a ".repeat(N / 4),
  "deep list": "- ".repeat(N / 2),
  "long line of spaces": `a${" ".repeat(N)}x`,
  "many newlines": "\n".repeat(N),
};
let failed = false;
for (const [name, input] of Object.entries(cases)) {
  const t = performance.now();
  renderMarkdown(input);
  const ms = performance.now() - t;
  const ok = ms < LIMIT_MS;
  failed ||= !ok;
  console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(20)} ${ms.toFixed(1)} ms`);
}
process.exit(failed ? 1 : 0);
