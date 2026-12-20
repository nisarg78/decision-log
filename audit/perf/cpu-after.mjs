// After-fix CPU timing for findRelated and export (Worker-side JS only).
// Builds a 200-completed-decision SQLite copy with f32 embeddings, runs the real SQL once per
// statement and caches the rows, so the timed runs measure only what the Worker's CPU does.
//   npx esbuild audit/perf/cpu-entry.ts --bundle --platform=node --format=esm --outfile=/tmp/perf/cpu-bundle.mjs
//   node audit/perf/cpu-after.mjs /tmp/perf/explain-copy.sqlite
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
const M = await import("/tmp/perf/cpu-bundle.mjs");
for (const f of ["", "-wal", "-shm", "-journal"]) fs.rmSync("/tmp/perf/after.sqlite" + f, { force: true });
fs.copyFileSync(process.argv[2], "/tmp/perf/after.sqlite");
const sq = new DatabaseSync("/tmp/perf/after.sqlite");
// Make 200 completed rows with dense 768-d vectors, stored in the new f32 format.
const done = sq.prepare("SELECT * FROM decisions WHERE status='COMPLETED'").all();
const cols = Object.keys(done[0]);
const ins = sq.prepare(`INSERT INTO decisions (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`);
sq.exec("DROP TRIGGER IF EXISTS decisions_insert_draft");
for (let i = done.length; i < 200; i++) ins.run(...cols.map((c) => (c === "id" ? crypto.randomUUID() : done[i % done.length][c])));
const vec = () => Array.from({ length: 768 }, () => Math.random() - 0.5);
const upd = sq.prepare("UPDATE decisions SET embedding = ?, embedding_model = 'gemini-embedding-2' WHERE id = ?");
for (const r of sq.prepare("SELECT id FROM decisions WHERE status='COMPLETED' AND is_private = 0").all()) upd.run(M.encodeVector(vec()), r.id);
console.log("completed rows:", sq.prepare("SELECT count(*) n FROM decisions WHERE status='COMPLETED'").get().n);

const cache = new Map();
function rows(sql, args) {
  const key = sql + JSON.stringify(args);
  if (!cache.has(key)) cache.set(key, sq.prepare(sql).all(...args.map((a) => (typeof a === "boolean" ? Number(a) : a))));
  return cache.get(key);
}
const DB = {
  prepare(sql) {
    let args = [];
    const st = {
      bind(...a) { args = a; return st; },
      async all() { return { results: rows(sql, args), meta: {} }; },
      async first() { return rows(sql, args)[0] ?? null; },
      async run() { return { meta: { changes: 0 } }; },
    };
    return st;
  },
  async batch(list) { return Promise.all(list.map((s) => s.all())); },
};
const env = { DB, GEMINI_API_KEY: "k", GEMINI_MODEL_FAST: "f", GEMINI_MODEL_BALANCED: "b", GEMINI_MODEL_DEEP: "d", GEMINI_EMBEDDING_MODEL: "gemini-embedding-2", GEMINI_EMBEDDING_DIMS: "768" };
const q = vec();
globalThis.fetch = async () => new Response(JSON.stringify({ embedding: { values: q } }), { headers: { "content-type": "application/json" } });
const draft = M.toDecision(sq.prepare("SELECT * FROM decisions WHERE status='DRAFT' LIMIT 1").get());

async function time(label, fn, n = 21) {
  const t0 = performance.now(); await fn(); const cold = performance.now() - t0;
  const xs = [];
  for (let i = 0; i < n; i++) { const t = performance.now(); await fn(); xs.push(performance.now() - t); }
  xs.sort((a, b) => a - b);
  console.log(`${label.padEnd(58)} cold ${cold.toFixed(2).padStart(6)} ms  median ${xs[n >> 1].toFixed(2).padStart(6)} ms  p90 ${xs[Math.floor(n * 0.9)].toFixed(2).padStart(6)} ms`);
}
await time("findRelated, embedding path (200 completed, 768-d f32)", async () => {
  const r = await M.findRelated(env, draft); if (r.method !== "embedding") throw new Error(r.method);
});
await time("findRelated, keyword path (private decision)", async () => {
  const r = await M.findRelated(env, { ...draft, is_private: true }); if (!r.method.startsWith("keyword")) throw new Error(r.method);
});
const u = (q) => new URL("https://x/api/export/page?" + q);
const firstMsgs = await M.exportPage(DB, u("kind=messages&limit=300"));
await time("export page: 50 decisions (JSON)", () => M.exportPage(DB, u("kind=decisions&limit=50")).then((p) => JSON.stringify(p)));
await time("export page: 50 decisions (Markdown)", () => M.exportPage(DB, u("kind=decisions&limit=50&format=md")).then((p) => JSON.stringify(p)));
await time("export page: 300 messages (JSON)", () => M.exportPage(DB, u("kind=messages&limit=300")).then((p) => JSON.stringify(p)));
await time("export page: 300 messages (Markdown)", () => M.exportPage(DB, u("kind=messages&limit=300&format=md")).then((p) => JSON.stringify(p)));
await time("export page: next 300 messages (JSON)", () => M.exportPage(DB, u("kind=messages&limit=300&after=" + encodeURIComponent(firstMsgs.next))).then((p) => JSON.stringify(p)));
