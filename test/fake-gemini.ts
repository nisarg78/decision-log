// A fake Gemini API for tests. It intercepts fetch() to generativelanguage.googleapis.com,
// records every call, and answers based on the endpoint and the JSON schema requested.
import { vi } from "vitest";
import { GEMINI_BASE } from "../src/gemini";

export interface GeminiCall {
  url: string;
  kind: "generate" | "stream" | "embed" | "models";
  model: string;
  body: any;
  headers: Headers;
}

type Reply = Response | (() => Response);

export interface FakeOptions {
  /** Responses to return before normal behaviour (e.g. a 429). Use functions for route-level tests:
   *  Workers forbids handing a Response created in the test to a different request. */
  queue?: Reply[];
  /** Override JSON answers for generateContent by schema property name. */
  answers?: Record<string, unknown>;
  streamPieces?: string[];
  embedding?: (text: string) => number[];
}

export function hashEmbedding(text: string): number[] {
  const v = new Array(32).fill(0);
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 3)) {
    let h = 7;
    for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    v[h % 32] += 1;
  }
  return v;
}

export function defaultAnswer(schema: any): unknown {
  const props = schema?.properties ?? {};
  if (props.impact_type) {
    return { impact_type: "haircut", impact_reason: "Months to play out.", category: "career", false_binary: true, third_option_suggestion: "Try it part-time first.", advice: "Set a bar." };
  }
  if (props.questions) {
    return { questions: [
      { question: "What would failure look like?", why_it_matters: "Hindsight.", targets: "success_criteria" },
      { question: "Who disagrees?", why_it_matters: "Echo chamber.", targets: "evidence" },
    ] };
  }
  if (props.quadrant) {
    return { process_quality: "sound", outcome_quality: "bad", quadrant: "bad_break", process_assessment: "Good options.", luck_assessment: "Market fell.", resulting_flag: "blaming_self_for_bad_luck", resulting_explanation: "Process was fine.", key_lessons: ["Ask one more person."], wisdom_rule: "Before a team move, define failure in numbers.", wisdom_category: "career" };
  }
  if (props.decision_statement) {
    return { title: "Move to design?", decision_statement: "Whether to move to the design team.", options_considered: ["Move", "Stay"], chosen_option: "Move", reasoning_and_evidence: "Two projects went well.", assumptions: ["Lead stays"], success_criteria: "Ship one design.", downside_or_regret_check: "Lose seniority.", suggested_review_months: 6 };
  }
  return { ok: true };
}

function sse(pieces: string[]): Response {
  const body = pieces
    .map((p, i) => `data: ${JSON.stringify({ candidates: [{ content: { parts: i === 0 ? [{ text: "thinking...", thought: true }, { text: p }] : [{ text: p }] } }] })}\n\n`)
    .join("");
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

type Handler = (url: string, init?: RequestInit) => Promise<Response>;
let current: Handler | null = null;

/**
 * Installed once per test file (see apply-migrations.ts). Gemini URLs go to the active fake, or,
 * when no fake is active, get a clear 503 so no test ever reaches the real API.
 */
export function installNetworkGuard(): void {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(GEMINI_BASE)) return realFetch(input as RequestInfo, init);
    if (current) return current(url, init);
    return Response.json({ error: { message: "network to Gemini is disabled in tests (no fake installed)" } }, { status: 503 });
  });
}

export function installFakeGemini(opts: FakeOptions = {}) {
  const calls: GeminiCall[] = [];
  const queue = [...(opts.queue ?? [])];
  current = async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const kind: GeminiCall["kind"] = url.includes(":streamGenerateContent")
      ? "stream"
      : url.includes(":embedContent")
        ? "embed"
        : url.includes(":generateContent")
          ? "generate"
          : "models";
    const model = /\/models\/([^:?]+)/.exec(url)?.[1] ?? "";
    calls.push({ url, kind, model, body, headers: new Headers(init?.headers) });
    const queued = queue.shift();
    if (queued) return typeof queued === "function" ? queued() : queued;
    if (kind === "generate") {
      const schema = body?.generationConfig?.responseSchema;
      const key = Object.keys(schema?.properties ?? {})[0] ?? "";
      const answer = opts.answers?.[key] ?? defaultAnswer(schema);
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] });
    }
    if (kind === "embed") {
      const text = body?.content?.parts?.[0]?.text ?? "";
      return Response.json({ embedding: { values: (opts.embedding ?? hashEmbedding)(text) } });
    }
    if (kind === "stream") return sse(opts.streamPieces ?? ["Hello", " there", "!"]);
    return Response.json({ models: [{ name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash", supportedGenerationMethods: ["generateContent"] }] });
  };
  return {
    calls,
    restore: () => {
      current = null;
    },
  };
}

export function rateLimit(retryAfterSeconds: string | null, body = "{}"): () => Response {
  return () => new Response(body, { status: 429, headers: retryAfterSeconds === null ? {} : { "Retry-After": retryAfterSeconds } });
}
