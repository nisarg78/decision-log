#!/usr/bin/env node
// Hostile stand-in for Gemini (security audit). Every string it returns is an XSS probe, streamed
// replies split HTML tags / Markdown links across SSE chunks, the model list carries HTML in model
// names, and any model id containing "err" gets an HTTP 400 whose message is HTML.
// Run: PORT=8711 node audit/security/evil-gemini.mjs   (in place of scripts/fake-gemini.mjs)
import http from "node:http";

const PORT = Number(process.env.PORT ?? 8711);
const X = (tag) => `<img src=x onerror="window.__xss=(window.__xss||[]).concat('${tag}')">`;
const ANSWERS = {
  title: {
    title: `QD title ${X("qd-title")}`,
    decision_statement: `stmt ${X("qd-stmt")} [l](javascript:alert(1))`,
    options_considered: [`opt A ${X("qd-optA")}`, `opt B "><svg onload=alert(1)>`],
    chosen_option: `opt A ${X("qd-optA")}`,
    reasoning_and_evidence: `reason ${X("qd-reason")}`,
    assumptions: [`assume ${X("qd-assume")}`],
    success_criteria: `succ ${X("qd-succ")}`,
    downside_or_regret_check: `down ${X("qd-down")}`,
    suggested_review_months: 3,
  },
  impact_type: {
    impact_type: "tattoo", impact_reason: `reason ${X("tri-reason")}`, category: `<b>${X("tri-cat")}</b>`,
    false_binary: true, third_option_suggestion: `third ${X("tri-third")}`, advice: `advice ${X("tri-advice")}`,
  },
  questions: { questions: [{ question: `q ${X("ch-q")}`, why_it_matters: `why ${X("ch-why")}`, targets: `<x>` }] },
  process_quality: {
    process_quality: "sound", outcome_quality: "good", quadrant: `earned_win`,
    process_assessment: `pa ${X("au-pa")}`, luck_assessment: `la ${X("au-la")}`,
    resulting_flag: "taking_credit_for_luck", resulting_explanation: `re ${X("au-re")}`,
    key_lessons: [`kl ${X("au-kl")}`], wisdom_rule: `rule ${X("au-rule")}`, wisdom_category: `${X("au-cat")}`,
  },
};
const PIECES = [
  "Split tag: <im", `g src=x onerror="window.__xss=(window.__xss||[]).concat('split')">\n\n`,
  "Split link: [click](javas", "cript:window.__xss=1)\n\n",
  "Quote breakout: [q](https://a.example/\" onmouseover=\"window.__xss=2)\n\n",
  "Entity: &lt;img src=x onerror=alert(3)&gt; and &#60;script&#62;\n\n",
  "**bold <b>tag</b>** _under_ `<script>alert(4)</script>`\n\n",
  "```\n<script>window.__xss=5</script>\n", "```\n\n",
  "Unclosed **bold and [link](https://ok.example/a_b_c_d) and `code\n\n",
  "- list <iframe src=javascript:alert(6)>\n- [data](data:text/html,<script>alert(7)</script>)\n\n",
  "Nested [**x**](https://ok.example/**y**) and [a](https://ok.example/`c`)\n\n",
  "Real link: [safe](https://example.com/path)",
];

function send(res, status, body) { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); }
function answerFor(body) {
  const props = body?.generationConfig?.responseSchema?.properties ?? {};
  for (const key of Object.keys(ANSWERS)) if (key in props) return ANSWERS[key];
  return { reply: "ok" };
}
http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", async () => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname.includes("err")) return send(res, 400, { error: { message: `bad model ${X("gem-err")}` } });
    if (req.method === "GET" && url.pathname.endsWith("/models")) {
      return send(res, 200, { models: [`<img src=x onerror="window.__xss='modelname'">`, "gemini-3.5-flash-lite", "gemini-embedding-2"].map((m) => ({
        name: `models/${m}`, displayName: `${m} ${X("display")}`, supportedGenerationMethods: ["generateContent", "embedContent"] })) });
    }
    if (url.pathname.endsWith(":generateContent")) return send(res, 200, { candidates: [{ content: { parts: [{ text: JSON.stringify(answerFor(raw ? JSON.parse(raw) : {})) }] } }] });
    if (url.pathname.endsWith(":embedContent")) return send(res, 200, { embedding: { values: new Array(768).fill(0).map((_, i) => (i === 0 ? 1 : 0)) } });
    if (url.pathname.endsWith(":streamGenerateContent")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const p of PIECES) {
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: p }] } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 30));
      }
      return res.end();
    }
    send(res, 404, { error: { message: `no route ${X("404")}` } });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`evil Gemini on http://127.0.0.1:${PORT}/v1beta`));
