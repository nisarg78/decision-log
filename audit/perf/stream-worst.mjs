import { renderMarkdown } from "/home/claude/v2/decision-log/public/js/markdown.js";
for (const size of [2000, 5000, 10000, 20000]) {
  const reply = "See [".repeat(size / 5);
  let total = 0, worst = 0, frames = 0;
  for (let i = 160; i <= reply.length; i += 160) { const s = performance.now(); renderMarkdown(reply.slice(0, i)); const d = performance.now() - s; total += d; worst = Math.max(worst, d); frames++; }
  const s = performance.now(); renderMarkdown(reply); const one = performance.now() - s;
  console.log(`'See [' reply ${size} chars: single render ${one.toFixed(1)} ms; streamed: ${frames} frames, total ${total.toFixed(0)} ms main-thread, worst frame ${worst.toFixed(1)} ms`);
}
for (const size of [2000, 8000, 16000, 32000]) {
  const t = '{"title":"x",' + "\n".repeat(size) + '"a":1}';
  const s = performance.now(); t.trim().replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, ""); const d = performance.now() - s;
  console.log(`parseJsonText regex on Gemini JSON with ${size} newlines inside: ${d.toFixed(1)} ms`);
}
