// perf-profiler: pathological-input timing for public/js/markdown.js and server regexes that see user/AI text.
// Doubles input size (n, 2n, 4n) to detect super-linear growth: ratio ~2 = linear, ~4 = quadratic.
// Usage: node audit/perf/redos.mjs
import { renderMarkdown } from "../../public/js/markdown.js";
const time = (fn) => { fn(); const ts = []; for (let i = 0; i < 3; i++) { const s = performance.now(); fn(); ts.push(performance.now() - s); } return ts.sort((a, b) => a - b)[1]; };
const cases = {
  "50k '*'": (n) => "*".repeat(n),
  "50k '_'": (n) => "_".repeat(n),
  "50k '['": (n) => "[".repeat(n),
  "50k '`'": (n) => "`".repeat(n),
  "'[a](' repeated": (n) => "[a](".repeat(n / 4),
  "'**a' repeated": (n) => "**a".repeat(n / 3),
  "'*a' repeated": (n) => "*a".repeat(n / 2),
  "'_a' repeated": (n) => "_a".repeat(n / 2),
  "'__a' repeated": (n) => "__a".repeat(n / 3),
  "'[a' repeated (no ])": (n) => "[a".repeat(n / 2),
  "'[a]' + '(http://x' repeated": (n) => "[a](http://x".repeat(n / 12),
  "'`a' repeated": (n) => "`a".repeat(n / 2),
  "'a ' * n (one long line)": (n) => "a ".repeat(n / 2),
  "deeply nested list (n/8 lines)": (n) => Array.from({ length: n / 8 }, (_, i) => " ".repeat(i % 200) + "- item").join("\n"),
  "n/2 list items '- *x'": (n) => "- *x\n".repeat(n / 5),
  "continuation lines in one list item": (n) => "- start\n" + "  more text\n".repeat(n / 12),
  "spaces then text (line regexes)": (n) => " ".repeat(n) + "x",
  "50k '#'": (n) => "#".repeat(n),
  "'1.' repeated": (n) => "1.".repeat(n / 2),
  "unclosed fence + n lines": (n) => "```\n" + "code\n".repeat(n / 5),
  "realistic 20 KB reply x(n/20k)": (n) => longReply(n),
};
function longReply(n) { let s = ""; while (s.length < n) s += "## Step\n\nSome **bold** and _it_ and `code` and [link](https://example.com/x) text here.\n\n- **a**: b\n- c\n\n```js\nx()\n```\n\n1. one\n2. two\n\n"; return s; }
const N = 50_000;
const rows = [];
for (const [name, gen] of Object.entries(cases)) {
  const t1 = time(() => renderMarkdown(gen(N)));
  const t2 = time(() => renderMarkdown(gen(2 * N)));
  const t4 = time(() => renderMarkdown(gen(4 * N)));
  const ratio = t4 / t2;
  rows.push({ name, ms50k: +t1.toFixed(2), ms100k: +t2.toFixed(2), ms200k: +t4.toFixed(2), ratio: +ratio.toFixed(2), superlinear: ratio > 3 && t4 > 20 });
  console.log(`${name.padEnd(40)} 50k ${t1.toFixed(1).padStart(8)} ms  100k ${t2.toFixed(1).padStart(8)} ms  200k ${t4.toFixed(1).padStart(9)} ms  x${ratio.toFixed(2)}${ratio > 3 && t4 > 20 ? "  <-- SUPER-LINEAR" : ""}`);
}
// Server-side regexes on user or Gemini text
const server = {
  "gemini.ts:161 parseJsonText /\\s*```$/ on 'a'+spaces+'x'": (n) => { const t = "a" + " ".repeat(n) + "x"; return () => t.trim().replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, ""); },
  "gemini.ts:161 on '{' + '\\n'*n + 'x' (AI output)": (n) => { const t = "{" + "\n ".repeat(n / 2) + "x}"; return () => t.trim().replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, ""); },
  "coach.ts:271 keywords split on n chars": (n) => { const t = "word ".repeat(n / 5); return () => t.toLowerCase().split(/[^\p{L}\p{N}]+/u); },
  "chat.ts:158 title /\\s+/g on n spaces": (n) => { const t = " ".repeat(n) + "x"; return () => t.replace(/\s+/g, " ").slice(0, 60); },
  "db.ts:20 /:\\s*SQLITE_CONSTRAINT.*$/ on ':'+spaces": (n) => { const t = ":" + " ".repeat(n); return () => t.replace(/:\s*SQLITE_CONSTRAINT.*$/, ""); },
  "ask.js SSE /^event: (.*)$/m on long data": (n) => { const t = "event: delta\ndata: " + "x".repeat(n); return () => [t.match(/^event: (.*)$/m), t.match(/^data: (.*)$/m)]; },
};
console.log("\n-- server / client protocol regexes --");
for (const [name, mk] of Object.entries(server)) {
  const f1 = mk(N), f2 = mk(2 * N), f4 = mk(4 * N);
  const t1 = time(f1), t2 = time(f2), t4 = time(f4);
  const ratio = t4 / t2;
  rows.push({ name, ms50k: +t1.toFixed(2), ms100k: +t2.toFixed(2), ms200k: +t4.toFixed(2), ratio: +ratio.toFixed(2), superlinear: ratio > 3 && t4 > 20 });
  console.log(`${name.padEnd(55)} 50k ${t1.toFixed(1).padStart(8)} ms  100k ${t2.toFixed(1).padStart(8)} ms  200k ${t4.toFixed(1).padStart(9)} ms  x${ratio.toFixed(2)}${ratio > 3 && t4 > 20 ? "  <-- SUPER-LINEAR" : ""}`);
}
// Streaming repaint cost in ask.js: full re-render of the accumulated text on every animation frame.
let total = 0; const reply = longReply(20_000); const step = 40; // ~40-char deltas
for (let i = step; i <= reply.length; i += step * 4) { const s = performance.now(); renderMarkdown(reply.slice(0, i)); total += performance.now() - s; }
console.log(`\nask.js stream repaint: 20 KB reply, one full renderMarkdown per frame (every 160 chars): total ${total.toFixed(1)} ms across ${Math.floor(reply.length / (step * 4))} frames`);
import fs from "node:fs"; fs.writeFileSync("/tmp/perf/redos.json", JSON.stringify(rows, null, 1));
