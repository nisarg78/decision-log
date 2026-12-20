#!/usr/bin/env node
// Check your Gemini API key and model names from a terminal, before or after deploying.
//
//   Windows PowerShell:  $env:GEMINI_API_KEY="your-key"; node scripts/check-gemini.mjs
//   macOS / Linux:       GEMINI_API_KEY=your-key node scripts/check-gemini.mjs
//
// (Or put GEMINI_API_KEY in .dev.vars.) It lists the models your key can use, says whether the
// model ids in wrangler.jsonc are among them, and makes one tiny call to the fast model and one
// to the embedding model. It sends no data from your log. The key never appears in a URL.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const base = (process.env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");

function devVar(name) {
  const file = join(root, ".dev.vars");
  if (!existsSync(file)) return "";
  const line = readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).trim().replace(/^"|"$/g, "") : "";
}

const key = process.env.GEMINI_API_KEY || devVar("GEMINI_API_KEY");
if (!key) {
  console.error("No GEMINI_API_KEY. Set it in your shell or in .dev.vars (see the README).");
  process.exit(2);
}

// Model ids from wrangler.jsonc ("vars"), so this checks exactly what the app will use.
const jsonc = readFileSync(join(root, "wrangler.jsonc"), "utf8");
const pick = (name) => jsonc.match(new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`))?.[1] ?? "";
const models = {
  fast: process.env.GEMINI_MODEL_FAST || pick("GEMINI_MODEL_FAST"),
  balanced: process.env.GEMINI_MODEL_BALANCED || pick("GEMINI_MODEL_BALANCED"),
  deep: process.env.GEMINI_MODEL_DEEP || pick("GEMINI_MODEL_DEEP"),
  embedding: process.env.GEMINI_EMBEDDING_MODEL || pick("GEMINI_EMBEDDING_MODEL"),
};
const dims = Number(pick("GEMINI_EMBEDDING_DIMS") || 768);

async function call(path, body) {
  const res = await fetch(`${base}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-goog-api-key": key, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try { msg = JSON.parse(text).error?.message ?? msg; } catch { /* not JSON */ }
    throw new Error(`HTTP ${res.status}: ${msg}`);
  }
  return JSON.parse(text);
}

let failed = false;
const mark = (ok) => (ok ? "OK  " : "FAIL");

let ids = new Set();
try {
  const list = await call("/models?pageSize=200");
  ids = new Set((list.models ?? []).map((m) => m.name.replace(/^models\//, "")));
  console.log(`Your key can use ${ids.size} models.`);
} catch (e) {
  failed = true;
  console.log(`${mark(false)} listing models: ${e.message}`);
}
for (const [tier, id] of Object.entries(models)) {
  const ok = ids.has(id);
  failed ||= !ok;
  console.log(`${mark(ok)} ${tier.padEnd(9)} ${id}${ok ? "" : "  <- not offered to this key; pick another in Settings > Models"}`);
}

for (const [label, run] of [
  [`tiny call to ${models.fast}`, () => call(`/models/${models.fast}:generateContent`, { contents: [{ role: "user", parts: [{ text: "Say ok." }] }] })],
  [`tiny embedding with ${models.embedding}`, () => call(`/models/${models.embedding}:embedContent`, { content: { parts: [{ text: "ping" }] }, outputDimensionality: dims })],
]) {
  const start = Date.now();
  try {
    await run();
    console.log(`${mark(true)} ${label} (${Date.now() - start} ms)`);
  } catch (e) {
    failed = true;
    console.log(`${mark(false)} ${label}: ${e.message}`);
  }
}

const usable = [...ids].filter((id) => /gemini/.test(id)).sort();
if (usable.length) console.log(`\nGemini models your key can use:\n  ${usable.join("\n  ")}`);
console.log(failed ? "\nSome checks failed (see above)." : "\nAll good.");
process.exit(failed ? 1 : 0);
