// Replace the fake Gemini's sparse embeddings (mostly zeros, ~1.5 KB JSON) with dense 768-d vectors at
// Gemini-like precision (~8 significant digits, ~9-10 KB JSON), so row sizes and JSON.parse/cosine costs are realistic.
// Usage: node audit/perf/densify-embeddings.mjs <ids.json> > /tmp/perf/densify.sql
import fs from "node:fs";
const ids = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
let s = 7;
const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
for (const id of ids) {
  const v = Array.from({ length: 768 }, () => Number((r() * 0.06).toPrecision(8)));
  console.log(`UPDATE decisions SET embedding = '${JSON.stringify(v)}' WHERE id = '${id}';`);
}
