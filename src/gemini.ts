// Gemini REST client (generateContent, streamGenerateContent, embedContent, models.list).
//
// Every call goes through `openAi()`, which refuses BEFORE any network request when AI is turned
// off in Settings, the decision is private, or no API key is set. Calls have timeouts, and an
// HTTP 429 is retried once, honouring Google's Retry-After (if it asks for more than
// MAX_RETRY_WAIT_MS we don't wait; we report how long to wait instead).

import { ApiError } from "./http";
import { activeModels, loadSettings, type Models, type Tier } from "./settings";

export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const TIMEOUT_MS = 45_000;
/** A streamed reply may take as long as it needs, but not go silent for longer than this (CHAOS-5). */
export const STREAM_IDLE_MS = 30_000;
/** ...and never run longer than this in total. */
export const STREAM_MAX_MS = 5 * 60_000;
export const MAX_RETRY_WAIT_MS = 8_000;

export interface AiTarget {
  /** Set when the call is about a specific decision; private decisions are refused. */
  isPrivate?: boolean;
}

export class Gemini {
  constructor(
    private readonly apiKey: string,
    readonly models: Models,
    readonly embeddingDims: number,
    private readonly base: string = GEMINI_BASE,
  ) {}

  private async request(url: string, body: unknown | null, signal?: AbortSignal): Promise<Response> {
    const doFetch = () =>
      fetch(url, {
        method: body === null ? "GET" : "POST",
        headers: { "x-goog-api-key": this.apiKey, ...(body === null ? {} : { "Content-Type": "application/json" }) },
        body: body === null ? undefined : JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
      });
    let res: Response;
    try {
      res = await doFetch();
      if (res.status === 429) {
        const waitMs = retryAfterMs(res, await res.clone().text());
        if (waitMs > MAX_RETRY_WAIT_MS) throw rateLimited(waitMs);
        await new Promise((r) => setTimeout(r, waitMs));
        res = await doFetch();
        if (res.status === 429) throw rateLimited(retryAfterMs(res, await res.clone().text()));
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new ApiError(504, "ai_timeout", "Gemini took too long to answer. Try again.");
      }
      throw new ApiError(502, "ai_error", "Couldn't reach Gemini.");
    }
    if (!res.ok) {
      const text = await res.text();
      let message = text.slice(0, 300);
      try {
        message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
      } catch {
        /* not JSON */
      }
      throw new ApiError(502, "ai_error", `Gemini error (HTTP ${res.status}): ${message}`);
    }
    return res;
  }

  /** Ask for a JSON object matching `schema` (Gemini's OpenAPI-style schema). */
  async generateJson(tier: Tier, system: string, prompt: string, schema: unknown, temperature = 0.4): Promise<unknown> {
    const model = this.models[tier];
    const res = await this.request(`${this.base}/models/${model}:generateContent`, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature },
    });
    return parseJsonText(extractText(await res.json()));
  }

  /** Embed text for similarity search. Returns the vector and the model that made it. */
  async embed(text: string): Promise<{ vector: number[]; model: string }> {
    const model = this.models.embedding;
    const res = await this.request(`${this.base}/models/${model}:embedContent`, {
      model: `models/${model}`,
      content: { parts: [{ text }] },
      outputDimensionality: this.embeddingDims,
    });
    return { vector: extractEmbedding(await res.json()), model };
  }

  /** Stream a chat reply. Yields text pieces as they arrive. */
  async *streamChat(
    tier: Tier,
    system: string,
    contents: { role: "user" | "model"; text: string }[],
  ): AsyncGenerator<string> {
    const model = this.models[tier];
    // The 45 s limit covers waiting for the reply to start. After that, the stream only has to
    // keep moving: a long answer isn't cut off, a stalled one is (CHAOS-5).
    const controller = new AbortController();
    let stalled = false;
    let timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const deadline = setTimeout(() => controller.abort(), STREAM_MAX_MS);
    try {
      const res = await this.request(
        `${this.base}/models/${model}:streamGenerateContent?alt=sse`,
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: contents.map((c) => ({ role: c.role, parts: [{ text: c.text }] })),
          generationConfig: { temperature: 0.7 },
        },
        controller.signal,
      );
      if (!res.body) throw new ApiError(502, "ai_error", "Gemini sent an empty stream.");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stalled = true;
          controller.abort();
        }, STREAM_IDLE_MS);
        let chunk: ReadableStreamReadResult<string>;
        try {
          chunk = await reader.read();
        } catch {
          throw new ApiError(504, "ai_timeout", stalled ? "Gemini stopped sending for 30 seconds." : "The reply took too long.");
        }
        const { value, done } = chunk;
        if (done) break;
        buffer += value;
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const event = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const piece = sseText(event);
          if (piece) yield piece;
        }
      }
      const tail = sseText(buffer);
      if (tail) yield tail;
    } finally {
      clearTimeout(timer);
      clearTimeout(deadline);
    }
  }

  /** Models this key can use (for the "Test Gemini" button). */
  async listModels(): Promise<{ id: string; display_name: string; methods: string[] }[]> {
    const res = await this.request(`${this.base}/models?pageSize=200`, null);
    const body = (await res.json()) as {
      models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[];
    };
    return (body.models ?? []).map((m) => ({
      id: (m.name ?? "").replace(/^models\//, ""),
      display_name: m.displayName ?? "",
      methods: m.supportedGenerationMethods ?? [],
    }));
  }
}

function rateLimited(waitMs: number): ApiError {
  const secs = Math.max(1, Math.ceil(waitMs / 1000));
  return new ApiError(429, "ai_rate_limited", `Gemini is busy (rate limit). Try again in about ${secs} seconds.`);
}

/** Wait time from Retry-After, or Google's RetryInfo ("retryDelay": "12s"), default 2s. */
export function retryAfterMs(res: Response, body: string): number {
  const header = res.headers.get("Retry-After");
  if (header && /^\d+(\.\d+)?$/.test(header.trim())) return Number(header) * 1000;
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  if (m) return Number(m[1]) * 1000;
  return 2_000;
}

export function extractText(response: unknown): string {
  const r = response as {
    promptFeedback?: { blockReason?: string };
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  };
  if (r.promptFeedback?.blockReason) throw new ApiError(502, "ai_error", `Gemini blocked the request (${r.promptFeedback.blockReason}).`);
  const parts = r.candidates?.[0]?.content?.parts;
  if (!parts) throw new ApiError(502, "ai_error", `Gemini returned no answer (${r.candidates?.[0]?.finishReason ?? "unknown"}).`);
  const text = parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("");
  if (!text.trim()) throw new ApiError(502, "ai_error", "Gemini returned an empty answer.");
  return text;
}

export function parseJsonText(text: string): unknown {
  // Strip a ``` fence without a backtracking regex: `\s*```$` was quadratic on long runs of
  // whitespace in a model reply (PERF-03).
  let trimmed = text.trim();
  if (trimmed.startsWith("```")) trimmed = trimmed.replace(/^```(?:json)?/, "").trimStart();
  if (trimmed.endsWith("```")) trimmed = trimmed.slice(0, -3).trimEnd();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    throw new ApiError(502, "ai_error", "Gemini's answer wasn't valid JSON.");
  }
}

export function extractEmbedding(response: unknown): number[] {
  const r = response as { embedding?: { values?: number[] }; embeddings?: { values?: number[] }[] };
  const values = r.embedding?.values ?? r.embeddings?.[0]?.values;
  if (!values?.length) throw new ApiError(502, "ai_error", "Gemini returned no embedding.");
  return values;
}

function sseText(event: string): string {
  let out = "";
  for (const line of event.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const chunk = JSON.parse(data) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
      for (const p of chunk.candidates?.[0]?.content?.parts ?? []) if (!p.thought && p.text) out += p.text;
    } catch {
      /* ignore malformed keep-alive lines */
    }
  }
  return out;
}

/**
 * The one door to Gemini. Throws (without any network call) if AI is off in Settings, the target
 * decision is private, or there's no API key.
 */
export async function openAi(env: Env, target: AiTarget = {}): Promise<Gemini> {
  if (target.isPrivate) {
    throw new ApiError(403, "private", "This decision is private, so it is never sent to Gemini.");
  }
  const settings = await loadSettings(env.DB);
  if (!settings.ai_enabled) throw new ApiError(503, "ai_disabled", "AI is turned off in Settings.");
  if (!env.GEMINI_API_KEY) {
    throw new ApiError(503, "ai_not_configured", "No Gemini API key is set on the server (GEMINI_API_KEY).");
  }
  const dims = Number(env.GEMINI_EMBEDDING_DIMS) || 768;
  const base = env.GEMINI_BASE_URL && /^https?:\/\//.test(env.GEMINI_BASE_URL) ? env.GEMINI_BASE_URL.replace(/\/$/, "") : GEMINI_BASE;
  return new Gemini(env.GEMINI_API_KEY, activeModels(env, settings), dims, base);
}
