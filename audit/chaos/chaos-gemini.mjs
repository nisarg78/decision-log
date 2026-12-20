#!/usr/bin/env node
// chaos-qa: configurable fake Gemini (based on scripts/fake-gemini.mjs) with a control endpoint.
//   POST /__mode {"generate":"ok|429|429-noretry|429-long|500|503|badjson|truncated|empty|hang",
//                 "stream":"ok|drop|hang|slow|500|429-long|empty", "embed":"ok|500|hang", "count": n}
//   GET  /__stats  -> call counters
// "count" (optional) applies the mode to the next n calls of that kind and then reverts to ok.
import http from "node:http";

const PORT = Number(process.env.PORT ?? 8714);
const mode = { generate: "ok", stream: "ok", embed: "ok" };
const remaining = { generate: Infinity, stream: Infinity, embed: Infinity };
const stats = { generate: 0, stream: 0, embed: 0, models: 0, log: [] };

const AUDIT = {
  process_quality: "sound", outcome_quality: "good", quadrant: "earned_win",
  process_assessment: "Measurable bar.", luck_assessment: "Little luck.", resulting_flag: "none",
  resulting_explanation: "", key_lessons: ["Write the stop rule first."],
  wisdom_rule: "Decide the stop rule before you start.", wisdom_category: "career",
};
const ANSWERS = {
  title: {
    title: "Four-day week", decision_statement: "Whether to trial a four-day week.",
    options_considered: ["Trial it", "Keep five days"], chosen_option: "Trial it",
    reasoning_and_evidence: "Two teams did it.", assumptions: ["Output holds"],
    success_criteria: "Same tickets shipped.", downside_or_regret_check: "Cheap to undo.", suggested_review_months: 3,
  },
  impact_type: { impact_type: "haircut", impact_reason: "Months.", category: "career", false_binary: false, third_option_suggestion: "", advice: "Set a bar." },
  questions: { questions: [{ question: "What counts as output?", why_it_matters: "Baseline.", targets: "success_criteria" }] },
  process_quality: AUDIT,
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}
function answerFor(body) {
  const props = body?.generationConfig?.responseSchema?.properties ?? {};
  for (const key of Object.keys(ANSWERS)) if (key in props) return ANSWERS[key];
  return { text: "ok" };
}
function take(kind) {
  const m = mode[kind];
  if (remaining[kind] !== Infinity) {
    remaining[kind] -= 1;
    if (remaining[kind] <= 0) { mode[kind] = "ok"; remaining[kind] = Infinity; }
  }
  return m;
}
function failCommon(res, m) {
  if (m === "429") { send(res, 429, { error: { message: "quota" } }, { "retry-after": "1" }); return true; }
  if (m === "429-noretry") { send(res, 429, { error: { message: "quota" } }); return true; }
  if (m === "429-long") { send(res, 429, { error: { message: "quota" } }, { "retry-after": "30" }); return true; }
  if (m === "500") { send(res, 500, { error: { message: "internal upstream failure" } }); return true; }
  if (m === "503") { send(res, 503, "<html>Service Unavailable</html>", { "content-type": "text/html" }); return true; }
  if (m === "hang") { return true; /* never answer */ }
  return false;
}

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", async () => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname === "/__mode") {
      const b = raw ? JSON.parse(raw) : {};
      for (const k of ["generate", "stream", "embed"]) if (b[k]) { mode[k] = b[k]; remaining[k] = b.count ?? Infinity; }
      return send(res, 200, { mode });
    }
    if (url.pathname === "/__stats") return send(res, 200, { ...stats, mode });
    if (url.pathname === "/__reset") { stats.generate = stats.stream = stats.embed = stats.models = 0; stats.log = []; return send(res, 200, {}); }
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
    stats.log.push({ t: Date.now(), path: url.pathname });
    if (req.method === "GET" && url.pathname.endsWith("/models")) {
      stats.models++;
      return send(res, 200, { models: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-carbon", "gemini-embedding-2"].map((m) => ({
        name: `models/${m}`, displayName: m, supportedGenerationMethods: m.includes("embedding") ? ["embedContent"] : ["generateContent", "streamGenerateContent"],
      })) });
    }
    if (url.pathname.endsWith(":generateContent")) {
      stats.generate++;
      const m = take("generate");
      if (failCommon(res, m)) return;
      if (m === "badjson") return send(res, 200, { candidates: [{ content: { parts: [{ text: "Sure! Here is your answer: not json at all" }] } }] });
      if (m === "truncated") { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"candidates":[{"content":{"parts":[{"text":"{\\"proc'); }
      if (m === "empty") return send(res, 200, { candidates: [] });
      return send(res, 200, { candidates: [{ content: { parts: [{ text: JSON.stringify(answerFor(body)) }] } }] });
    }
    if (url.pathname.endsWith(":embedContent")) {
      stats.embed++;
      const m = take("embed");
      if (failCommon(res, m)) return;
      const v = new Array(body.outputDimensionality ?? 768).fill(0); v[0] = 1;
      return send(res, 200, { embedding: { values: v } });
    }
    if (url.pathname.endsWith(":streamGenerateContent")) {
      stats.stream++;
      const m = take("stream");
      if (failCommon(res, m)) return;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const piece = (t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`;
      if (m === "empty") return res.end();
      if (m === "drop") {
        res.write(piece("First half of the answer, "));
        await new Promise((r) => setTimeout(r, 300));
        res.write(piece("then the connection "));
        await new Promise((r) => setTimeout(r, 300));
        return req.socket.destroy(); // network drop mid-stream
      }
      if (m === "streamhang") { res.write(piece("Started, then silence. ")); return; /* never ends */ }
      if (m === "slow") {
        // A long but healthy answer: one piece every 5 s for ~60 s.
        for (let i = 0; i < 12; i++) {
          res.write(piece(`Part ${i + 1}. `));
          await new Promise((r) => setTimeout(r, 5000));
        }
        return res.end();
      }
      for (const p of ["Here's a way to think about it. ", "Name the stop rule."]) {
        res.write(piece(p));
        await new Promise((r) => setTimeout(r, 40));
      }
      return res.end();
    }
    send(res, 404, { error: { message: `chaos gemini: no route for ${url.pathname}` } });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`chaos Gemini on http://127.0.0.1:${PORT}/v1beta`));
