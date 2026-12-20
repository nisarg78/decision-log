// perf-profiler CPU timing of src/ hot paths in Node 22 (V8, same engine as workerd). Usage:
//   npx esbuild audit/perf/cpu-entry.ts --bundle --platform=node --format=esm --outfile=/tmp/perf/cpu-bundle.mjs
//   node audit/perf/cpu.mjs /tmp/perf/explain-copy.sqlite audit/perf/fixture-export.json
// Reports cold (1st run) and warm median/p90 over 21 runs. Machine is shared (2 cores, other auditors) => noisy.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { webcrypto } from "node:crypto";
const M = await import("/tmp/perf/cpu-bundle.mjs");
if (!webcrypto.subtle.timingSafeEqual) {
  webcrypto.subtle.timingSafeEqual = (a, b) => { const x = new Uint8Array(a), y = new Uint8Array(b); let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]; return d === 0; };
}
const sq = new DatabaseSync(process.argv[2], { readOnly: true });
const fixtureText = fs.readFileSync(process.argv[3], "utf8");
const fixture = JSON.parse(fixtureText);

// --- 200 completed rows with dense 768-d embeddings (clone the 80 seeded completed rows) ---
const completed = sq.prepare("SELECT * FROM decisions WHERE status='COMPLETED'").all();
const withEmb = sq.prepare("SELECT embedding FROM decisions WHERE embedding IS NOT NULL").all().map((r) => r.embedding);
const rows200 = Array.from({ length: 200 }, (_, i) => ({ ...completed[i % completed.length], id: crypto.randomUUID(), embedding: withEmb[i % withEmb.length], embedding_model: "gemini-embedding-2" }));
const all200 = sq.prepare("SELECT * FROM decisions").all();
const rowsBytes = JSON.stringify(rows200).length;

// Mock D1 that hands back pre-materialised rows (so we time Worker-side JS, not SQLite).
function mockDb(map) {
  const stmt = (sql) => ({ sql, bind() { return this; }, async all() { return { results: map(sql), meta: {} }; }, async first() { return map(sql)[0] ?? null; }, async run() { return { meta: { changes: 1 } }; } });
  return { prepare: stmt, async batch(s) { return Promise.all(s.map((x) => (x.all ? x.all() : x))); } };
}
const histDb = mockDb((sql) => sql.includes("wisdom_rule FROM") ? completed.filter((r) => !r.is_private).slice(0, 30).map((r) => ({ title: r.title, wisdom_rule: r.wisdom_rule })) : all200.filter((r) => !r.is_private && r.status !== "DRAFT").slice(0, 100));
const exportDb = mockDb((sql) => sql.includes("FROM decisions") ? all200 : sql.includes("FROM chat_threads") ? fixture.chat_threads : sql.includes("FROM chat_messages") ? fixture.chat_messages : []);
const importDb = mockDb(() => []);

const query = JSON.parse(withEmb[0]);
const target = M.toDecision(completed[0]);
const words = `${target.title} ${target.description} ${target.phase1.decision_statement}`;

const relatedCompute = (useEmbedding) => {
  let hits = 0;
  for (const row of rows200) {
    const past = M.toDecision(row);
    const v = row.embedding ? JSON.parse(row.embedding) : null;
    const score = useEmbedding && v ? M.cosine(query, v) : M.keywordSimilarity(words, M.documentText(past));
    if (score > 0.08) hits++;
  }
  return hits;
};
const chunk50 = { format: "decision-log-export", version: 1, exported_at: "x", decisions: fixture.decisions.slice(100, 150).map((d) => ({ ...d, id: crypto.randomUUID() })), chat_threads: [], chat_messages: [], settings: [] };
const chunk50Text = JSON.stringify(chunk50);
const msgChunk = { format: "decision-log-export", version: 1, exported_at: "x", decisions: [], chat_threads: fixture.chat_threads, chat_messages: fixture.chat_messages.slice(0, 500), settings: [] };
const msgChunkText = JSON.stringify(msgChunk);

const cases = {
  "passphraseMatches (2x SHA-256 + timingSafeEqual)": async () => M.passphraseMatches("use-a-long-random-passphrase-here", "use-a-long-random-passphrase-here"),
  "findRelated compute: 200 rows toDecision + JSON.parse(768-d) + cosine": async () => relatedCompute(true),
  "findRelated compute: 200 rows keyword path (private / no embeddings)": async () => relatedCompute(false),
  "  - JSON.parse 200 embeddings only": async () => { for (const r of rows200) JSON.parse(r.embedding); },
  "  - cosine x200 only (pre-parsed)": (() => { const vs = rows200.map((r) => JSON.parse(r.embedding)); return async () => { for (const v of vs) M.cosine(query, v); }; })(),
  "  - keywordSimilarity x200 only": (() => { const docs = rows200.map((r) => M.documentText(M.toDecision(r))); return async () => { for (const d of docs) M.keywordSimilarity(words, d); }; })(),
  "  - D1 result materialisation proxy: JSON.parse(200 full rows)": (() => { const t = JSON.stringify(rows200); return async () => JSON.parse(t); })(),
  "historyContext (30 rules + 100 decisions keyword ranked)": async () => M.historyContext(histDb, "How should I think about billing latency evidence?"),
  "export JSON: buildExport + JSON.stringify (200 dec, 1000 msgs)": async () => JSON.stringify(await M.buildExport(exportDb)).length,
  "export MD: buildExport + toMarkdown": async () => M.toMarkdown(await M.buildExport(exportDb)).length,
  "  - toMarkdown only (chat filter is O(threads x messages))": (() => { let f; return async () => { f ??= await M.buildExport(exportDb); return M.toMarkdown(f).length; }; })(),
  "import 50-decision chunk: JSON.parse body + importData": async () => M.importData(importDb, JSON.parse(chunk50Text)),
  "import 500-message chunk (1.8 MB): JSON.parse body + importData": async () => M.importData(importDb, JSON.parse(msgChunkText)),
  "list endpoint: 200 rows toDecision + JSON.stringify": async () => JSON.stringify(all200.map(M.toDecision)).length,
};
const out = {};
for (const [name, fn] of Object.entries(cases)) {
  const t0 = performance.now(); await fn(); const cold = performance.now() - t0;
  const ts = [];
  for (let i = 0; i < 21; i++) { const s = performance.now(); await fn(); ts.push(performance.now() - s); }
  ts.sort((a, b) => a - b);
  out[name] = { cold: +cold.toFixed(2), median: +ts[10].toFixed(2), p90: +ts[18].toFixed(2) };
  console.log(`${name.padEnd(70)} cold ${cold.toFixed(2).padStart(7)} ms  median ${ts[10].toFixed(2).padStart(7)} ms  p90 ${ts[18].toFixed(2).padStart(7)} ms`);
}
console.log(`sizes: 200 related rows JSON=${(rowsBytes / 1024).toFixed(0)} KB, chunk50 body=${(chunk50Text.length / 1024).toFixed(0)} KB, msg chunk body=${(msgChunkText.length / 1024).toFixed(0)} KB`);
fs.writeFileSync("/tmp/perf/cpu.json", JSON.stringify(out, null, 1));
