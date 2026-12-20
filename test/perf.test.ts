// Performance regressions from the audit: pathological input must stay linear (PERF-03, PERF-07)
// and the compact vector format must round-trip (PERF-01).
// Note: workerd falls back to a linear-time regex engine on heavy backtracking, so a timing test
// here can't catch a quadratic regex. scripts/redos-check.mjs runs the Markdown renderer in plain
// Node for that (part of `npm run check`); these tests pin the behaviour.
import { describe, expect, it } from "vitest";
import { parseJsonText } from "../src/gemini";
import { decodeVector, encodeVector } from "../src/db";
import { renderMarkdown } from "../public/js/markdown.js";

const ms = (fn: () => unknown) => {
  const t = performance.now();
  fn();
  return performance.now() - t;
};

describe("no quadratic regexes", () => {
  it("parseJsonText strips fences and stays fast on huge whitespace runs (PERF-03)", () => {
    expect(parseJsonText('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonText('```\n{"a":2}```')).toEqual({ a: 2 });
    expect(parseJsonText('{"a":3}')).toEqual({ a: 3 });
    // Was ~477 ms for 32k newlines; anything near that means the backtracking is back.
    expect(ms(() => { try { parseJsonText(`{"a":1}${"\n".repeat(32_000)}x`); } catch { /* not JSON */ } })).toBeLessThan(50);
    expect(ms(() => { try { parseJsonText(`\`\`\`${" ".repeat(64_000)}`); } catch { /* not JSON */ } })).toBeLessThan(50);
  });

  it("markdown stays linear on runs of [ * _ ` and half-open links (PERF-07)", () => {
    for (const s of ["[".repeat(100_000), "*".repeat(100_000), "_".repeat(100_000), "`".repeat(100_000), "[a](http://x".repeat(10_000)]) {
      expect(ms(() => renderMarkdown(s))).toBeLessThan(200);
    }
  });

  it("formatting never reaches inside a link URL (SEC-12)", () => {
    const html = renderMarkdown("[docs](https://example.com/a_b_c__d**e**)");
    expect(html).toContain('href="https://example.com/a_b_c__d**e**"');
    expect(html).not.toMatch(/href="[^"]*<(em|strong)>/);
  });
});

describe("compact vectors (PERF-01)", () => {
  it("round-trip at float32 precision and still read old JSON vectors", () => {
    const v = Array.from({ length: 768 }, (_, i) => Math.sin(i) / 3);
    const stored = encodeVector(v);
    expect(stored.startsWith("f32:")).toBe(true);
    expect(stored.length).toBeLessThan(JSON.stringify(v).length / 2);
    const back = Array.from(decodeVector(stored)!);
    expect(back).toHaveLength(768);
    back.forEach((x, i) => expect(x).toBeCloseTo(v[i]!, 6));
    expect(Array.from(decodeVector(JSON.stringify([0.5, -1]))!)).toEqual([0.5, -1]);
    expect(decodeVector("f32:not base64!")).toBeNull();
    expect(decodeVector("{}")).toBeNull();
  });
});
