// REL-001 regression: if the streamed reply can't be saved (thread deleted mid-stream), the
// stream still ends with an error event and closes, instead of hanging.
import { describe, expect, it } from "vitest";
import { api as rawApi, call, signIn } from "./helpers";
import { installFakeGemini } from "./fake-gemini";

describe("chat job failure", () => {
  it("closes the stream with an error event when the reply can't be saved (REL-001)", async () => {
    const cookie = await signIn();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fake = installFakeGemini({
      queue: [
        () => {
          const enc = new TextEncoder();
          const chunk = (t: string) => enc.encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`);
          return new Response(
            new ReadableStream({
              async start(c) {
                c.enqueue(chunk("first"));
                await gate;
                c.enqueue(chunk(" second"));
                c.close();
              },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
          );
        },
      ],
    });
    const { body: t } = await rawApi("/api/chat/threads", { body: {}, cookie });
    const res = await call(`/api/chat/threads/${t.id}/messages`, { body: { content: "hello there" }, cookie });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = dec.decode((await reader.read()).value);
    // The user deletes the chat (e.g. from another tab) while the reply is streaming.
    expect((await rawApi(`/api/chat/threads/${t.id}`, { method: "DELETE", cookie })).status).toBe(204);
    release();
    const outcome = await Promise.race([
      (async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return "closed";
          text += dec.decode(value);
        }
      })(),
      new Promise((r) => setTimeout(() => r("still open after 3s"), 3000)),
    ]);
    fake.restore();
    expect(outcome).toBe("closed");
    expect(text).toMatch(/event: error/);
    expect(text).toContain("couldn't be saved");
  });
});
