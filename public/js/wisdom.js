// The Wisdom tab (rules you've earned from reviews) and Settings (coach, models, data, sign-out).
import { api, request } from "./api.js";
import { store } from "./store.js";
import { app, frame, backLink } from "./main.js";
import { $, $$, esc, fmtDay, fmtDateOf, localToday, ICONS, QUADRANTS, toast, sheet, confirmSheet, busy } from "./util.js";

const CATEGORY_LABEL = {
  career: "Career", finance: "Money", product: "Product", personal: "Personal",
  health: "Health", relationships: "Relationships", other: "Other",
};

export async function renderWisdom() {
  const view = frame({
    title: "Wisdom",
    tab: "wisdom",
    right: `<a class="icon-btn" href="#/settings" aria-label="Settings">${ICONS.gear}</a>`,
  });
  let rules = [];
  if (app.online) {
    view.innerHTML = `<p class="loading">Gathering your rules…</p>`;
    try { rules = await api.get("/api/wisdom"); } catch (e) { if (!e.offline) throw e; }
    if (!view.isConnected) return; // the user moved on while it loaded (CHAOS-4)
  }
  if (!app.online) {
    rules = store.list().filter((d) => d.status === "COMPLETED" && d.wisdom_rule).map((d) => ({
      decision_id: d.id, title: d.title, rule: d.wisdom_rule, category: d.wisdom_category ?? d.category ?? "other", completed_at: d.completed_at,
    }));
  }
  const reviewed = store.list().filter((d) => d.status === "COMPLETED" && d.audit);
  const tally = Object.fromEntries(Object.keys(QUADRANTS).map((k) => [k, reviewed.filter((d) => d.audit.quadrant === k).length]));
  let filter = "all";

  const draw = () => {
    const cats = [...new Set(rules.map((r) => r.category))];
    const shown = filter === "all" ? rules : rules.filter((r) => r.category === filter);
    view.innerHTML = `
      <p class="lede">Rules you've earned by checking your own decisions against what happened.</p>
      ${reviewed.length ? `<h2>Luck vs. process</h2>
        <div class="summary-grid">${Object.entries(QUADRANTS).map(([k, q]) => `<div><b>${tally[k]}</b><span class="small">${esc(q.name)}</span></div>`).join("")}</div>` : ""}
      ${rules.length ? `
        <div class="filters" role="group" aria-label="Filter by area">
          <button type="button" class="chip" data-cat="all" aria-pressed="${filter === "all"}">All</button>
          ${cats.map((c) => `<button type="button" class="chip" data-cat="${esc(c)}" aria-pressed="${filter === c}">${esc(CATEGORY_LABEL[c] ?? c)}</button>`).join("")}
        </div>
        <ul class="wisdom-list">${shown.map((r) => `<li>
          <blockquote>${esc(r.rule)}</blockquote>
          <a href="#/d/${esc(r.decision_id)}/audit">From “${esc(r.title)}”, ${esc(fmtDateOf(r.completed_at))}</a>
        </li>`).join("")}</ul>`
      : `<div class="empty"><p>No rules yet.</p><p class="muted">Each time you complete a review, the coach turns what you learned into one short rule and keeps it here.</p></div>`}`;
    $$("[data-cat]", view).forEach((b) => b.addEventListener("click", () => { filter = b.dataset.cat; draw(); }));
  };
  draw();
}

// ---------- settings ----------

const MODEL_ROWS = [
  ["fast", "Fast", "Quick Dump and sizing up"],
  ["balanced", "Balanced", "Audits, challenges, chat"],
  ["deep", "Deep", "Tattoo-sized decisions, Deep chat"],
  ["embedding", "Embeddings", "Finding similar decisions"],
];

export async function renderSettings() {
  const view = frame({ title: "Settings", tab: "wisdom", left: backLink("#/wisdom", "Back to Wisdom") });
  const s = app.online ? await app.refreshSettings() : app.settings;
  if (!view.isConnected) return; // the user moved on while it loaded (CHAOS-4)
  if (!s.models) s.models = {};
  const overrides = s.model_overrides ?? {};
  view.innerHTML = `
    ${app.online ? "" : `<p class="muted">Settings can be changed when you're online.</p>`}
    <section aria-labelledby="coach-h">
      <h2 id="coach-h">Coach</h2>
      <label class="toggle">
        <span><b>Use Gemini</b><br><span class="small muted">Off means nothing is sent to Google, from any screen.</span></span>
<span class="switch-wrap"><span class="switch-state" aria-hidden="true"></span><input type="checkbox" class="switch" role="switch" id="ai-enabled" ${s.ai_enabled ? "checked" : ""}></span>
      </label>
      <p class="small">${s.gemini_key_configured
        ? "Gemini API key: set."
        : "Gemini API key: not set. Add the GEMINI_API_KEY secret in Cloudflare (see the README)."}</p>
      <div class="field">
        <label class="field-label" for="default-tier">Default model for new chats</label>
        <select id="default-tier">${["fast", "balanced", "deep"].map((t) => `<option value="${t}" ${s.default_tier === t ? "selected" : ""}>${t[0].toUpperCase() + t.slice(1)}</option>`).join("")}</select>
      </div>
      <details class="fold">
        <summary>Models</summary>
        <p class="small muted">Leave a box empty to use the default. Model names change often; check them with the test button.</p>
        ${MODEL_ROWS.map(([k, label, use]) => `<div class="field">
          <label class="field-label" for="m-${k}">${label}</label>
          <p class="hint">${use}. Now: ${esc(s.models?.[k] ?? "")}</p>
          <input type="text" id="m-${k}" data-model="${k}" value="${esc(overrides[k] ?? "")}" placeholder="${esc(s.model_defaults?.[k] ?? "")}" autocapitalize="off" autocorrect="off" spellcheck="false">
        </div>`).join("")}
        <button type="button" class="btn btn-outline" id="check-gemini" ${app.aiReady() ? "" : "disabled"}>Test Gemini &amp; list models</button>
        ${app.aiReady() ? "" : `<p class="small muted">${esc(s.ai_enabled ? (s.gemini_key_configured ? "Connect to the internet to test." : "Add the Gemini API key first.") : "Turn on Use Gemini and save first.")}</p>`}
        <div id="check-result" aria-live="polite"></div>
        <button type="button" class="btn" id="save-settings">Save models</button>
      </details>
      <p class="form-error" id="settings-error" role="alert"></p>
    </section>

    <section aria-labelledby="data-h">
      <h2 id="data-h">Your data</h2>
      <p class="small muted">A backup includes every decision, chat and setting. Keep it somewhere safe; it isn't encrypted.</p>
      <div class="actions">
        <button type="button" class="btn btn-outline" data-export="json">Download backup (JSON)</button>
        <button type="button" class="btn btn-outline" data-export="md">Download as text (Markdown)</button>
      </div>
      <button type="button" class="btn btn-outline" id="import-btn">Restore from a backup…</button>
      <input type="file" id="import-file" accept="application/json,.json" hidden>
    </section>

    <section aria-labelledby="phone-h">
      <h2 id="phone-h">This phone</h2>
      <p class="small">To open Decision Log like an app: in Safari, tap Share, then Add to Home Screen.</p>
      <button type="button" class="btn btn-danger" id="sign-out">Sign out of this phone</button>
    </section>`;

  const lockWhenOffline = () => {
    if (app.online) return;
    $$("input, select, #save-settings", view).forEach((el) => { el.disabled = true; });
  };
  lockWhenOffline();

  // Switches apply the moment they change (UX-2): "Use Gemini" off must never wait for a Save.
  async function saveSettings(patch, okMessage) {
    const err = $("#settings-error");
    err.textContent = "";
    app.settings = await api.put("/api/settings", patch);
    store.saveSettings(app.settings);
    toast(okMessage);
  }
  $("#ai-enabled").addEventListener("change", async (e) => {
    const on = e.target.checked;
    try {
      await saveSettings({ ai_enabled: on }, on ? "Gemini is on." : "Gemini is off. Nothing is sent to Google.");
    } catch (ex) {
      e.target.checked = !on;
      $("#settings-error").textContent = ex.message;
    }
  });
  $("#default-tier").addEventListener("change", async (e) => {
    try {
      await saveSettings({ default_tier: e.target.value }, "Default model for new chats saved.");
    } catch (ex) {
      $("#settings-error").textContent = ex.message;
    }
  });
  $("#save-settings").addEventListener("click", async (e) => {
    const model_overrides = {};
    $$("[data-model]", view).forEach((i) => { model_overrides[i.dataset.model] = i.value.trim(); });
    const done = busy(e.currentTarget, "Saving…");
    try {
      await saveSettings({ model_overrides }, "Models saved.");
      // Update the "Now:" lines in place, so the screen doesn't jump or fold up (UX-7).
      MODEL_ROWS.forEach(([k]) => {
        const hint = $(`#m-${k}`)?.previousElementSibling;
        if (hint) hint.textContent = hint.textContent.replace(/Now: .*$/, `Now: ${app.settings.models?.[k] ?? ""}`);
      });
    } catch (ex) {
      $("#settings-error").textContent = ex.message;
    }
    done();
  });

  $$("[data-export]", view).forEach((b) => b.addEventListener("click", async () => {
    if (!app.online) { toast("You're offline. Download a backup when you're back online.", true); return; }
    const done = busy(b, "Preparing…");
    try {
      await downloadExport(b.dataset.export);
    } catch (ex) {
      toast(`Download stopped: ${ex.message}`, true);
    }
    done();
  }));
  $("#import-btn").addEventListener("click", () => $("#import-file").click());
  $("#import-file").addEventListener("change", (e) => importFile(e.target));

  $("#sign-out").addEventListener("click", async () => {
    if (!app.online) {
      // Signing out has to end the session on the server too, or this phone stays signed in (CHAOS-7).
      await sheet({
        title: "Signing out needs a connection",
        body: "The server has to end this phone's session. Sign out when you're back online.",
        actions: [{ label: "OK", value: "ok" }],
      });
      return;
    }
    const unsynced = store.unsyncedDraftIds().length;
    const ok = await confirmSheet({
      title: "Sign out of this phone?",
      body: `The copy of your decisions kept on this phone is removed. Everything on the server stays.${unsynced ? ` ${unsynced} draft change${unsynced === 1 ? " hasn't" : "s haven't"} synced yet and will be lost.` : ""}`,
      ok: "Sign out",
      style: "danger",
    });
    if (!ok) return;
    try {
      await api.post("/api/auth/logout");
    } catch (ex) {
      toast(`Couldn't sign out: ${ex.message}`, true);
      return;
    }
    store.clearAll();
    location.hash = "#/";
    window.dispatchEvent(new CustomEvent("signed-out"));
  });

  $("#check-gemini").addEventListener("click", async (e) => {
    const done = busy(e.currentTarget, "Testing…");
    const out = $("#check-result");
    try {
      const r = await api.post("/api/settings/check-gemini");
      const row = (label, ok, text) => `<li><b>${ok ? "✓" : "✗"} ${esc(label)}</b> ${esc(text)}</li>`;
      out.innerHTML = `
        <div class="note ${r.ok ? "" : "note-warn"}">
          <p><b>${r.ok ? "Gemini works with these models." : "Something needs fixing."}</b></p>
          <ul class="problems">
            ${MODEL_ROWS.map(([k, label]) => {
              const a = r.active[k];
              return row(label, a.listed !== false, a.listed === null ? `${a.id} (couldn't check the list)` : a.listed ? a.id : `${a.id} isn't offered to your key. Pick one from the list below.`);
            }).join("")}
            ${row("Test call", r.generate.ok, r.generate.ok ? `${r.generate.ms} ms` : r.generate.error)}
            ${row("Test embedding", r.embed.ok, r.embed.ok ? `${r.embed.ms} ms` : r.embed.error)}
          </ul>
          ${r.list_error ? `<p class="small">Couldn't list models: ${esc(r.list_error)}</p>` : ""}
        </div>
        ${r.available.length ? `<p class="small muted">Models your key can use. Tap one to copy its name.</p>
        <ul class="model-list">${r.available.map((m) => `<li><button type="button" class="link-btn" data-copy="${esc(m.id)}">${esc(m.id)}</button></li>`).join("")}</ul>` : ""}`;
      $$("[data-copy]", out).forEach((b) => b.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(b.dataset.copy); toast(`Copied ${b.dataset.copy}`); }
        catch { toast(b.dataset.copy); }
      }));
    } catch (ex) {
      out.innerHTML = `<div class="note note-warn"><p>${esc(ex.message)}</p></div>`;
    }
    done();
  });
}

/** Every page of one kind of export, following the server's cursors. */
async function allPages(kind, format, take) {
  let after = "";
  for (;;) {
    const page = await api.get(`/api/export/page?kind=${kind}&format=${format}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    take(page);
    if (!page.next) return;
    after = page.next;
  }
}

/** Build the backup a page at a time (each request stays small for the server) and save it. */
async function downloadExport(format) {
  let body;
  let type;
  if (format === "md") {
    const parts = [];
    await allPages("decisions", "md", (p) => parts.push(p.text));
    await allPages("messages", "md", (p) => parts.push(p.text));
    body = parts.join("");
    type = "text/markdown";
  } else {
    const meta = await api.get("/api/export/page?kind=meta");
    const decisions = [];
    const messages = [];
    await allPages("decisions", "json", (p) => decisions.push(...p.items));
    await allPages("messages", "json", (p) => messages.push(...p.items));
    body = JSON.stringify({
      format: meta.format,
      version: meta.version,
      exported_at: meta.exported_at,
      decisions,
      chat_threads: meta.chat_threads,
      chat_messages: messages,
      settings: meta.settings,
    }, null, 1);
    type = "application/json";
  }
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `decision-log-${localToday()}.${format === "md" ? "md" : "json"}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  toast(format === "md" ? "Text copy downloaded." : "Backup downloaded.");
}

async function importFile(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast("That file isn't a Decision Log backup.", true);
    return;
  }
  const decisions = Array.isArray(data.decisions) ? data.decisions : [];
  const threads = Array.isArray(data.chat_threads) ? data.chat_threads : [];
  const messages = Array.isArray(data.chat_messages) ? data.chat_messages : [];
  const ok = await confirmSheet({
    title: "Restore this backup?",
    body: `It has ${decisions.length} decision${decisions.length === 1 ? "" : "s"} and ${threads.length} chat${threads.length === 1 ? "" : "s"}. Anything already here is kept as it is; only missing items are added.`,
    ok: "Restore",
  });
  if (!ok) return;

  // The server takes at most 50 decisions and 500 messages per request, so send it in parts.
  const base = { format: data.format, version: data.version, exported_at: data.exported_at };
  const parts = [];
  for (let i = 0; i < decisions.length; i += 50) {
    parts.push({ ...base, decisions: decisions.slice(i, i + 50), chat_threads: [], chat_messages: [], settings: i === 0 ? data.settings ?? [] : [] });
  }
  if (!decisions.length) parts.push({ ...base, decisions: [], chat_threads: [], chat_messages: [], settings: data.settings ?? [] });
  for (let i = 0; i < Math.max(messages.length, threads.length ? 1 : 0); i += 500) {
    parts.push({ ...base, decisions: [], chat_threads: threads, chat_messages: messages.slice(i, i + 500), settings: [] });
  }
  const total = { decisions: 0, chat_threads: 0, chat_messages: 0, settings: 0 };
  const skipped = [];
  try {
    for (const part of parts) {
      const r = await request("POST", "/api/import", part);
      for (const k of Object.keys(total)) total[k] += r.imported[k] ?? 0;
      skipped.push(...r.skipped);
    }
  } catch (ex) {
    toast(`Restore stopped: ${ex.message}`, true);
    return;
  }
  await sheet({
    title: "Backup restored",
    body: `Added ${total.decisions} decision${total.decisions === 1 ? "" : "s"}, ${total.chat_threads} chat${total.chat_threads === 1 ? "" : "s"} and ${total.chat_messages} message${total.chat_messages === 1 ? "" : "s"}. ${skipped.length ? `${skipped.length} item${skipped.length === 1 ? " was" : "s were"} skipped, mostly because they're already here.` : ""}`,
    actions: [{ label: "OK", value: "ok" }],
  });
}
