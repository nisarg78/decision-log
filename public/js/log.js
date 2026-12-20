// The Log tab (your decisions, grouped by what they need from you) and the "new decision" screen.
import { api } from "./api.js";
import { store } from "./store.js";
import { app, frame, backLink } from "./main.js";
import { $, $$, esc, fmtDay, fmtDateOf, daysUntil, relDays, impactChip, miniGrid, ICONS, busy, toast, lockDone, localToday } from "./util.js";

function progressOf(d) {
  const local = store.draft(d.id);
  return lockDone(local ? local.phase1 : d.phase1);
}

function entry(d) {
  const local = d.status === "DRAFT" ? store.draft(d.id) : null;
  const title = local?.title || d.title;
  const priv = d.is_private ? `<span class="private-tag">${ICONS.lock}Private</span>` : "";
  let meta = "";
  let cls = "";
  let extra = "";
  if (d.status === "DRAFT") {
    cls = "is-draft";
    meta = `<span>Draft</span><span class="nums">${progressOf(d)} of 7 done</span>${local ? "<span>Not synced yet</span>" : ""}`;
  } else if (d.status === "LOCKED") {
    meta = `<span>Locked ${esc(fmtDateOf(d.locked_at))}</span><span>Review ${esc(relDays(daysUntil(d.review_date)))}</span>`;
  } else if (d.status === "PENDING_REVIEW") {
    cls = "is-due";
    // A review started before its date isn't "due since" a future day (UX-11).
    meta = d.review_date > localToday()
      ? `<span>Reviewing early (planned for ${esc(fmtDay(d.review_date))})</span>`
      : `<span>Review due since ${esc(fmtDay(d.review_date))}</span>`;
  } else {
    meta = `<span>Reviewed ${esc(fmtDateOf(d.completed_at))}</span>`;
    extra = (d.wisdom_rule ? `<span class="entry-rule">${esc(d.wisdom_rule)}</span>` : "") + (d.audit ? miniGrid(d.audit.quadrant) : "");
  }
  return `<li class="entry ${cls}"><a href="#/d/${esc(d.id)}">
    <span class="entry-title">${esc(title)}</span>
    <span class="entry-meta">${impactChip(d.impact_type)}${meta}${priv}</span>
    ${extra}
  </a></li>`;
}

function section(title, items, note = "") {
  if (!items.length) return "";
  return `<section>
    <div class="section-head"><h2>${esc(title)}</h2><span class="count">${items.length}</span></div>
    ${note ? `<p class="small muted">${esc(note)}</p>` : ""}
    <ul class="entries">${items.map(entry).join("")}</ul>
  </section>`;
}

export async function renderLog() {
  const view = frame({
    title: "Decision Log",
    tab: "log",
    right: `<a class="icon-btn filled" href="#/new" aria-label="New decision">${ICONS.plus}</a>`,
  });
  let list = store.list();
  if (app.online) {
    view.innerHTML = `<p class="loading">Opening the ledger…</p>`;
    try {
      list = await api.get("/api/decisions");
      store.saveList(list);
    } catch (e) {
      if (!e.offline) throw e;
    }
    if (!view.isConnected) return; // the user moved on while it loaded (CHAOS-4)
  }
  if (!list.length) {
    view.innerHTML = `<div class="empty">
      <p>Nothing logged yet.</p>
      <p class="muted">Write down a decision you're making now: what you chose, why, and what would prove you right. In a few months you'll compare it with what actually happened.</p>
      <a class="btn" href="#/new">${ICONS.plus}Log a decision</a>
    </div>`;
    return;
  }
  const by = (s) => list.filter((d) => d.status === s);
  const locked = by("LOCKED").sort((a, b) => (a.review_date ?? "").localeCompare(b.review_date ?? ""));
  view.innerHTML =
    section("Ready to review", by("PENDING_REVIEW"), "Their review date has come. See how they turned out.") +
    section("Drafts", by("DRAFT"), "Finish and lock these before you know the outcome.") +
    section("Locked", locked) +
    section("Reviewed", by("COMPLETED"));
}

/** New decision: Quick Dump (the coach sorts a messy note) or write the fields yourself. */
export async function renderNew() {
  const view = frame({ title: "New decision", tabs: false, left: backLink("#/", "Back to the log") });
  let mode = app.aiReady() ? "dump" : "write";
  const draw = () => {
    view.innerHTML = `
      <p class="lede">Record it now, while the outcome is still unknown.</p>
      <div class="segmented" role="group" aria-label="How to start">
        <button type="button" data-mode="dump" aria-pressed="${mode === "dump"}">Quick Dump</button>
        <button type="button" data-mode="write" aria-pressed="${mode === "write"}">Write it myself</button>
      </div>
      <form id="new-form" novalidate>
        ${mode === "dump"
          ? `<div class="field">
              <label class="field-label" for="note">What are you deciding?</label>
              <p class="hint">Type it however it comes out: the options, what you're leaning towards, what worries you. The coach sorts it into a draft you can fix.</p>
              <textarea maxlength="5000" id="note" class="big" required minlength="10"></textarea>
            </div>`
          : `<div class="field">
              <label class="field-label" for="title">Short title</label>
              <input id="title" type="text" maxlength="200" required placeholder="Take the Berlin job offer?">
            </div>
            <div class="field">
              <label class="field-label" for="description">Context <span class="muted small">(optional)</span></label>
              <textarea maxlength="5000" id="description"></textarea>
            </div>`}
        <label class="toggle">
          <span><b>Keep private</b><br><span class="small muted">Never sent to Gemini, not even to find similar decisions.</span></span>
<span class="switch-wrap"><span class="switch-state" aria-hidden="true"></span><input type="checkbox" class="switch" role="switch" id="private"></span>
        </label>
        ${mode === "dump" && !app.aiReady() ? `<div class="note note-warn"><p>${esc(coachUnavailable())}</p></div>` : ""}
        <p class="form-error" id="new-error" role="alert"></p>
        <button class="btn btn-block" type="submit">${mode === "dump" ? "Turn into a draft" : "Start the draft"}</button>
      </form>`;
    $$("[data-mode]", view).forEach((b) => b.addEventListener("click", () => { mode = b.dataset.mode; draw(); }));
    $("#private", view).addEventListener("change", () => draw.keepPrivate = $("#private", view).checked);
    if (draw.keepPrivate) $("#private", view).checked = true;
    $("#new-form", view).addEventListener("submit", submit);
  };

  async function submit(e) {
    e.preventDefault();
    const err = $("#new-error");
    err.textContent = "";
    if (!app.online) {
      err.textContent = "You're offline. Starting a new decision needs a connection; drafts you've already started still work.";
      return;
    }
    const isPrivate = $("#private").checked;
    const button = e.submitter ?? $("#new-form button[type=submit]");
    if (mode === "write") {
      const title = $("#title").value.trim();
      if (!title) { fieldError("#title", "Give the decision a short title."); return; }
      const done = busy(button, "Starting…");
      try {
        const d = await api.post("/api/decisions", { title, description: $("#description").value.trim(), is_private: isPrivate });
        store.saveDecision(d);
        app.go(`#/d/${d.id}`, { replace: true });
      } catch (ex) { err.textContent = ex.message; done(); }
      return;
    }
    const note = $("#note").value.trim();
    if (note.length < 10) { fieldError("#note", "Say a little more first: a sentence or two about the decision."); return; }
    if (isPrivate || !app.aiReady()) {
      // No coach: keep the note as the draft's context and fill the fields by hand.
      const done = busy(button, "Starting…");
      try {
        const d = await api.post("/api/decisions", { title: firstLine(note), description: note, is_private: isPrivate });
        store.saveDecision(d);
        if (isPrivate) toast("Private: your note stays here. Fill in the fields yourself.");
        app.go(`#/d/${d.id}`, { replace: true });
      } catch (ex) { err.textContent = ex.message; done(); }
      return;
    }
    const done = busy(button, "The coach is sorting your note…");
    let d;
    try {
      d = await api.post("/api/decisions", { title: firstLine(note), description: note, is_private: false });
      store.saveDecision(d);
      const { suggestion } = await api.post(`/api/decisions/${d.id}/structure`, { note });
      d = await api.put(`/api/decisions/${d.id}/draft`, { title: suggestion.title || d.title, description: note, phase1: suggestion.phase1 });
      store.saveDecision(d);
      toast("The coach filled in what it could. Check each field before you lock.");
      app.go(`#/d/${d.id}`, { replace: true });
    } catch (ex) {
      if (d) {
        toast(`The coach couldn't sort it (${ex.message}). Your note is saved as the context.`, true);
        app.go(`#/d/${d.id}`, { replace: true });
      } else {
        err.textContent = ex.message;
        done();
      }
    }
  }
  draw();
}

/** Show an error under the form and point at the field it's about (UX-10). */
function fieldError(selector, message) {
  const field = $(selector);
  const err = $("#new-error");
  err.textContent = message;
  if (field) {
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-describedby", "new-error");
    field.addEventListener("input", () => field.removeAttribute("aria-invalid"), { once: true });
    field.focus();
  }
}

function firstLine(note) {
  const line = note.split("\n").find((l) => l.trim())?.trim() ?? "New decision";
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}

export function coachUnavailable(isPrivate = false) {
  if (isPrivate) return "This decision is private, so the coach is off for it.";
  if (!app.online) return "You're offline, so the coach isn't available.";
  if (!app.settings.ai_enabled) return "The coach is turned off in Settings.";
  if (!app.settings.gemini_key_configured) return "The coach needs a Gemini API key. See Settings.";
  return "";
}
