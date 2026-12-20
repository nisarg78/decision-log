// The Ask tab: a general chat with Gemini, streamed as it's written. Optionally adds your
// non-private decision history as context.
import { api, request } from "./api.js";
import { app, frame, backLink } from "./main.js";
import { coachUnavailable } from "./log.js";
import { renderMarkdown } from "./markdown.js";
import { $, $$, esc, fmtTime, ICONS, toast, confirmSheet, reducedMotion } from "./util.js";

const TIERS = [["fast", "Fast"], ["balanced", "Balanced"], ["deep", "Deep"]];

export async function renderAsk(threadId) {
  let thread = null;
  let messages = [];
  if (threadId) {
    if (!app.online) {
      frame({ title: "Ask", tab: "ask", left: backLink("#/ask", "All chats") }).innerHTML =
        `<div class="note"><p>Chats aren't saved on this phone. Open this one when you're back online.</p></div>`;
      return;
    }
    const seq = app.seq;
    const t = await api.get(`/api/chat/threads/${threadId}`);
    if (seq !== app.seq) return; // the user moved on while it loaded (CHAOS-4)
    messages = t.messages;
    thread = t;
  }
  const opts = {
    tier: thread?.model_tier ?? app.settings.default_tier ?? "balanced",
    history: thread?.use_history ?? false,
  };
  const view = frame({
    title: thread ? thread.title : "Ask",
    tab: "ask",
    left: thread ? backLink("#/ask", "All chats") : "",
    right: thread ? `<a class="icon-btn" href="#/ask" aria-label="New chat">${ICONS.plus}</a>` : "",
  });
  const why = coachUnavailable();
  const ready = app.aiReady();

  view.innerHTML = `
    <div class="chat-tools">
      <div class="segmented" role="group" aria-label="Model">
        ${TIERS.map(([k, l]) => `<button type="button" data-tier="${k}" aria-pressed="${opts.tier === k}">${l}</button>`).join("")}
      </div>
      <button type="button" class="pill" id="history-pill" aria-pressed="${opts.history}">Use my decisions</button>
    </div>
    <p class="small muted" id="history-hint">${opts.history ? "Your rules and similar decisions are sent with each question. Private decisions never are." : "Gemini sees only this chat."}</p>
    ${why ? `<div class="note note-warn"><p>${esc(why)}</p></div>` : ""}
    <div class="messages" id="messages" aria-live="polite">${messages.map(bubble).join("")}</div>
    ${!thread ? `<div id="threads"></div>` : ""}
    <form class="composer" id="composer">
      <textarea id="question" rows="1" maxlength="8000" aria-label="Ask anything" placeholder="Ask anything" ${ready ? "" : "disabled"}></textarea>
      <button type="submit" class="icon-btn filled" aria-label="Send" ${ready ? "" : "disabled"}>${ICONS.send}</button>
    </form>
    ${thread ? `<div class="actions"><button type="button" class="btn btn-danger" id="delete-chat">Delete this chat</button></div>` : ""}`;

  $$("[data-tier]", view).forEach((b) => b.addEventListener("click", () => {
    opts.tier = b.dataset.tier;
    $$("[data-tier]", view).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    persist();
  }));
  $("#history-pill").addEventListener("click", (e) => {
    opts.history = !opts.history;
    e.currentTarget.setAttribute("aria-pressed", String(opts.history));
    $("#history-hint").textContent = opts.history
      ? "Your rules and similar decisions are sent with each question. Private decisions never are."
      : "Gemini sees only this chat.";
    persist();
  });
  function persist() {
    if (thread && app.online) api.put(`/api/chat/threads/${thread.id}`, { model_tier: opts.tier, use_history: opts.history }).catch(() => {});
  }

  const box = $("#question");
  box.addEventListener("input", () => {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 144)}px`;
  });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("#composer").requestSubmit();
  });

  $("#delete-chat")?.addEventListener("click", async () => {
    if (!(await confirmSheet({ title: "Delete this chat?", body: "The chat and all its messages are removed for good.", ok: "Delete chat", style: "danger" }))) return;
    try {
      await api.del(`/api/chat/threads/${thread.id}`);
      toast("Chat deleted.");
      app.go("#/ask");
    } catch (e) {
      toast(e.message, true);
    }
  });

  let sending = false;
  $("#composer").addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = box.value.trim();
    if (!content || sending) return;
    if (!app.online) { toast("You're offline.", true); return; }
    sending = true;
    const send = $("#composer button");
    send.disabled = true;
    try {
      if (!thread) {
        thread = await api.post("/api/chat/threads", { model_tier: opts.tier, use_history: opts.history });
        // Switch the address without re-rendering, so the reply can stream into this screen,
        // and give the new chat the same top bar as any other chat (UX-4).
        history.replaceState({ depth: app.depth }, "", `#/ask/${thread.id}`);
        $("#threads")?.remove();
        $(".topbar .left").innerHTML = backLink("#/ask", "All chats");
        $(".topbar .right").innerHTML = `<a class="icon-btn" href="#/ask" aria-label="New chat">${ICONS.plus}</a>`;
        $(".topbar h1").textContent = content.length > 60 ? `${content.slice(0, 57).trimEnd()}…` : content;
      }
      box.value = "";
      box.style.height = "auto";
      $("#messages").insertAdjacentHTML("beforeend", bubble({ role: "user", content }));
      // Bring the question to the top, so it and the reply below it aren't hidden by the composer (UX-5).
      $("#messages").lastElementChild.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
      await stream(thread.id, { content, model_tier: opts.tier, use_history: opts.history });
    } catch (ex) {
      toast(ex.message, true);
      if (!box.value) box.value = content;
    }
    sending = false;
    send.disabled = false;
  });

  if (!thread && app.online) listThreads();
}

function bubble(m) {
  if (m.role === "user") return `<div class="msg msg-user">${esc(m.content)}</div>`;
  return `<div class="msg msg-model">${renderMarkdown(m.content)}${m.model ? `<p class="msg-meta">${esc(m.model)}${m.created_at ? `, ${esc(fmtTime(m.created_at))}` : ""}</p>` : ""}</div>`;
}

async function stream(threadId, body) {
  const res = await request("POST", `/api/chat/threads/${threadId}/messages`, body, { raw: true });
  const out = document.createElement("div");
  out.className = "msg msg-model";
  out.innerHTML = `<p class="muted"><span class="spinner" aria-hidden="true"></span> Thinking…</p>`;
  $("#messages").append(out);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let pending = false;
  const paint = () => {
    pending = false;
    out.innerHTML = renderMarkdown(text);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const raw = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const event = raw.match(/^event: (.*)$/m)?.[1];
      const dataLine = raw.match(/^data: (.*)$/m)?.[1];
      if (!event || !dataLine) continue;
      const data = JSON.parse(dataLine);
      if (event === "delta") {
        text += data.text;
        if (!pending) { pending = true; requestAnimationFrame(paint); }
      } else if (event === "done") {
        text = text || "_(empty reply)_";
        paint();
        out.insertAdjacentHTML("beforeend", `<p class="msg-meta">${esc(data.model ?? "")}</p>`);
      } else if (event === "error") {
        paint();
        out.insertAdjacentHTML("beforeend", `<div class="note note-warn"><p>${esc(data.error ?? "The reply was interrupted.")}</p></div>`);
      }
    }
  }
}

async function listThreads() {
  try {
    const threads = await api.get("/api/chat/threads");
    const el = $("#threads");
    if (!el || !threads.length) return;
    el.innerHTML = `<h2>Recent chats</h2><ul class="thread-list">${threads.slice(0, 30).map((t) =>
      `<li><a class="open-thread" href="#/ask/${esc(t.id)}">${esc(t.title)}<br><span class="small muted">${esc(fmtTime(t.updated_at))}</span></a></li>`).join("")}</ul>`;
  } catch { /* the list is optional */ }
}
