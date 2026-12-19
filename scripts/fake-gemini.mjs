#!/usr/bin/env node
// A stand-in for the Gemini API, for testing the app locally without a key or network.
// Run:   node scripts/fake-gemini.mjs            (listens on 127.0.0.1:8788)
// Then:  npx wrangler dev --var GEMINI_BASE_URL:http://127.0.0.1:8788/v1beta
// Never set GEMINI_BASE_URL in production.
import http from "node:http";

const PORT = Number(process.env.PORT ?? 8788);

const ANSWERS = {
  title: {
    title: "Move the team to a four-day week",
    decision_statement: "Whether to trial a four-day week for the product team this quarter.",
    options_considered: ["Trial the four-day week", "Keep five days"],
    chosen_option: "Trial the four-day week",
    reasoning_and_evidence: "Two teams I trust ran it for a quarter with no drop in output, and burnout scores here are the worst they've been.",
    assumptions: ["Output per person won't drop more than 10%", "Customers won't notice slower replies"],
    success_criteria: "Same number of shipped tickets and a better burnout score after 3 months.",
    downside_or_regret_check: "If output drops, we go back. Embarrassing, but cheap to undo.",
    suggested_review_months: 3,
  },
  impact_type: {
    impact_type: "haircut",
    impact_reason: "You can reverse it, but it will take a quarter to see the effect and a few weeks to undo.",
    category: "career",
    false_binary: true,
    third_option_suggestion: "Trial it with one squad first.",
    advice: "Decide the stop rule before you start.",
  },
  questions: {
    questions: [
      { question: "What will you count as 'output', and is it measured the same way now?", why_it_matters: "Without a baseline, any result looks like proof.", targets: "success_criteria" },
      { question: "Who covers customer replies on the fifth day?", why_it_matters: "This is the assumption most likely to break first.", targets: "assumptions" },
    ],
  },
  process_quality: {
    process_quality: "sound",
    outcome_quality: "good",
    quadrant: "earned_win",
    process_assessment: "You set a measurable bar, named the riskiest assumption and picked a cheap way back.",
    luck_assessment: "A quiet quarter for support helped, but the result doesn't rest on it.",
    resulting_flag: "none",
    resulting_explanation: "",
    key_lessons: ["Writing the stop rule first made the trial easy to judge."],
    wisdom_rule: "For reversible changes, decide the stop rule before you start, then run the trial.",
    wisdom_category: "career",
  },
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function answerFor(body) {
  const props = body?.generationConfig?.responseSchema?.properties ?? {};
  for (const key of Object.keys(ANSWERS)) if (key in props) return ANSWERS[key];
  return { text: "ok" };
}

function textOf(body) {
  return (body?.contents ?? []).flatMap((c) => c.parts ?? []).map((p) => p.text ?? "").join(" ");
}

function embedding(text, dims = 768) {
  const v = new Array(dims).fill(0);
  for (const w of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % dims] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", async () => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const body = raw ? JSON.parse(raw) : {};
    if (req.method === "GET" && url.pathname.endsWith("/models")) {
      return send(res, 200, { models: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-carbon", "gemini-embedding-2"].map((m) => ({
        name: `models/${m}`, displayName: m, supportedGenerationMethods: m.includes("embedding") ? ["embedContent"] : ["generateContent", "streamGenerateContent"],
      })) });
    }
    if (url.pathname.endsWith(":generateContent")) {
      if (url.pathname.includes("probe-missing")) return send(res, 404, { error: { message: "model not found" } });
      return send(res, 200, { candidates: [{ content: { parts: [{ text: JSON.stringify(answerFor(body)) }] } }] });
    }
    if (url.pathname.endsWith(":embedContent")) {
      return send(res, 200, { embedding: { values: embedding(textOf(body), body.outputDimensionality ?? 768) } });
    }
    if (url.pathname.endsWith(":streamGenerateContent")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const pieces = ["Here's a way to think about it.\n\n", "- **Name the stop rule** before you start.\n", "- Check the `riskiest` assumption first.\n\n", "Raw <b>HTML</b> stays text."];
      for (const p of pieces) {
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: p }] } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 40));
      }
      return res.end();
    }
    send(res, 404, { error: { message: `fake gemini: no route for ${url.pathname}` } });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`fake Gemini on http://127.0.0.1:${PORT}/v1beta`));
