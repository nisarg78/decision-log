// PERF-02: the backup is downloaded a page at a time; joined pages must equal the whole export.
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { api as rawApi, call, type CallOptions, signIn } from "./helpers";

let cookie = "";
const api = (path: string, opts: CallOptions = {}) => rawApi(path, { ...opts, cookie });

beforeAll(async () => {
  cookie = await signIn();
  for (let i = 0; i < 7; i++) {
    expect((await api("/api/decisions", { method: "POST", body: { title: `Paged decision ${i}` } })).status).toBe(201);
  }
  const t = "2026-01-01T00:00:0";
  await env.DB.batch([
    env.DB.prepare("INSERT INTO chat_threads (id, title, model_tier, use_history, created_at, updated_at) VALUES ('t-a', 'Thread A', 'balanced', 0, ?1, ?1)").bind(`${t}0Z`),
    env.DB.prepare("INSERT INTO chat_threads (id, title, model_tier, use_history, created_at, updated_at) VALUES ('t-b', 'Thread B', 'fast', 0, ?1, ?1)").bind(`${t}1Z`),
    ...Array.from({ length: 7 }, (_, i) =>
      env.DB.prepare("INSERT INTO chat_messages (id, thread_id, role, content, model, created_at) VALUES (?1, ?2, ?3, ?4, NULL, ?5)").bind(
        `m-${i}`, i < 5 ? "t-a" : "t-b", i % 2 ? "model" : "user", `message number ${i}`, `${t}${i}Z`,
      ),
    ),
  ]);
});

async function all(kind: string, format: "json" | "md", limit: number) {
  const pages: Record<string, unknown>[] = [];
  let after = "";
  for (let guard = 0; guard < 50; guard++) {
    const r = await api(`/api/export/page?kind=${kind}&format=${format}&limit=${limit}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    expect(r.status).toBe(200);
    const body = r.body as { next: string | null };
    pages.push(body as Record<string, unknown>);
    if (!body.next) break;
    after = body.next;
  }
  return pages;
}

describe("paged export", () => {
  it("decision pages cover every decision exactly once, in a stable order", async () => {
    const pages = await all("decisions", "json", 3);
    expect(pages.length).toBeGreaterThanOrEqual(3);
    const ids = pages.flatMap((p) => (p.items as { id: string }[]).map((d) => d.id));
    const whole = (await api("/api/export")).body as { decisions: { id: string }[] };
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set(whole.decisions.map((d) => d.id)));
    expect(JSON.stringify(pages)).not.toContain("embedding");
    expect(JSON.stringify(pages)).not.toContain('"version"');
  });

  it("message pages cover every message exactly once", async () => {
    const pages = await all("messages", "json", 3);
    const ids = pages.flatMap((p) => (p.items as { id: string }[]).map((m) => m.id));
    expect(ids).toEqual(["m-0", "m-1", "m-2", "m-3", "m-4", "m-5", "m-6"]);
  });

  it("meta carries the format, threads and settings", async () => {
    const meta = (await api("/api/export/page?kind=meta")).body as { format: string; version: number; chat_threads: unknown[]; settings: unknown[] };
    expect(meta.format).toBe("decision-log-export");
    expect(meta.version).toBe(1);
    expect(meta.chat_threads.length).toBe(2);
  });

  it("Markdown pages join into one document: one header, one heading per thread across page breaks", async () => {
    const text = [...(await all("decisions", "md", 3)), ...(await all("messages", "md", 3))].map((p) => p.text as string).join("");
    expect(text.match(/^# Decision Log$/gm)?.length).toBe(1);
    for (let i = 0; i < 7; i++) expect(text).toContain(`## Paged decision ${i}`);
    expect(text.match(/^## Thread A$/gm)?.length).toBe(1);
    expect(text.match(/^## Thread B$/gm)?.length).toBe(1);
    for (let i = 0; i < 7; i++) expect(text.match(new RegExp(`message number ${i}\\b`, "g"))?.length).toBe(1);
    expect(text.indexOf("## Thread A")).toBeLessThan(text.indexOf("message number 0"));
  });

  it("caps page sizes and rejects bad input", async () => {
    const big = (await api("/api/export/page?kind=decisions&limit=10000")).body as { items: unknown[] };
    expect(big.items.length).toBeLessThanOrEqual(50);
    expect((await api("/api/export/page?kind=decisions&limit=0")).status).toBe(400);
    expect((await api("/api/export/page?kind=decisions&after=nonsense")).status).toBe(400);
    expect((await api("/api/export/page?kind=embeddings")).status).toBe(400);
    expect((await call("/api/export/page?kind=decisions")).status).toBe(401);
  });
});
