// One decision, in whichever stage it's in: drafting (3 steps), locked, reviewing, reviewed.
import { api } from "./api.js";
import { store } from "./store.js";
import { app, frame, backLink } from "./main.js";
import { coachUnavailable } from "./log.js";
import {
  $, $$, esc, fmtDay, fmtTime, daysUntil, relDays, addMonths, localToday, impactChip, IMPACT, QUADRANTS,
  ICONS, busy, toast, sheet, confirmSheet, scrollToEl, lockChecks, fmtDateOf,
} from "./util.js";

async function load(id) {
  if (app.online) {
    try {
      const d = await api.get(`/api/decisions/${id}`);
      store.saveDecision(d);
      return d;
    } catch (e) {
      if (e.status === 404) store.forgetDecision(id);
      if (!e.offline) throw e;
    }
  }
  const cached = store.decision(id);
  if (!cached) throw Object.assign(new Error("This decision isn't saved on this phone. Open it again when you're online."), { status: 0 });
  return cached;
}

export async function renderDecision(id, tab) {
  const seq = app.seq;
  let d;
  try {
    d = await load(id);
  } catch (e) {
    if (e.status === 404) {
      // E.g. Back to a draft that has since been deleted (UX-3).
      if (seq === app.seq) {
        toast("That decision isn't in your log any more.");
        app.go("#/", { replace: true });
      }
      return;
    }
    throw e;
  }
  // The user moved on while this was loading: don't draw over the newer screen (CHAOS-4).
  if (seq !== app.seq) return;
  // Leftovers on the phone for a stage this decision has passed (CHAOS-3).
  if (d.status !== "DRAFT") store.clearDraft(d.id);
  if (d.status !== "PENDING_REVIEW") store.clearReflection(d.id);
  if (d.status === "DRAFT") return renderDraft(d);
  if (d.status === "LOCKED") return renderLocked(d);
  return renderReview(d, tab);
}

// ---------- shared pieces ----------

const lockedStamp = (d) =>
  `<p class="lock-stamp">${ICONS.lock}Locked ${esc(fmtTime(d.locked_at))}. It can't be changed.</p>`;

function record(d) {
  const p = d.phase1;
  const li = (items) => `<ul>${items.map((x) => `<li${x === p.chosen_option ? ' class="chosen"' : ""}>${esc(x)}${x === p.chosen_option ? " (chosen)" : ""}</li>`).join("")}</ul>`;
  const block = (label, value) => (value ? `<dt>${esc(label)}</dt><dd class="written">${esc(value)}</dd>` : "");
  return `<div class="locked-record">
    <dl class="record">
      ${block("The decision", p.decision_statement)}
      <dt>Options</dt><dd>${li(p.options_considered)}</dd>
      ${block("Reasoning and evidence", p.reasoning_and_evidence)}
      <dt>Assumptions that must hold</dt><dd>${li(p.assumptions)}</dd>
      ${block("What success looks like", p.success_criteria)}
      ${block("Downside and regret check", p.downside_or_regret_check)}
      ${p.custom_questions.map((q) => block(q.question, q.answer)).join("")}
      <dt>Review date</dt><dd>${esc(fmtDay(p.review_date))}</dd>
    </dl>
  </div>`;
}

function triageNote(t) {
  if (!t) return "";
  const i = IMPACT[t.impact_type];
  return `<div class="note">
    <p>${impactChip(t.impact_type)} <b>${esc(i?.blurb ?? "")}</b></p>
    ${t.impact_reason ? `<p>${esc(t.impact_reason)}</p>` : ""}
    ${t.false_binary && t.third_option_suggestion ? `<p><b>Is there a third option?</b> ${esc(t.third_option_suggestion)}</p>` : ""}
    ${t.advice ? `<p class="muted">${esc(t.advice)}</p>` : ""}
  </div>`;
}

function challengeList(c) {
  if (!c?.questions?.length) return "";
  return `<ol class="questions">${c.questions.map((q) => `<li><p class="q">${esc(q.question)}</p>${q.why_it_matters ? `<p class="why">${esc(q.why_it_matters)}</p>` : ""}</li>`).join("")}</ol>`;
}

// ---------- drafting ----------

const STEPS = [
  { name: "The decision", short: "Decision" },
  { name: "Your thinking", short: "Thinking" },
  { name: "How you'll judge it", short: "Judging" },
];
const stepMemory = new Map();

function clean(list) {
  return list.map((x) => x.trim()).filter(Boolean);
}

const checks = (p) => lockChecks(p);
const STEP_CHECKS = [["statement", "options"], ["reasoning", "assumptions"], ["success", "downside", "review"]];
const MISSING = {
  statement: "Describe the decision.",
  options: "List at least two options and pick the one you chose.",
  reasoning: "Write down your reasoning and evidence.",
  assumptions: "Add at least one assumption that must hold true.",
  success: "Say what success looks like.",
  downside: "Fill in the downside and regret check.",
  review: "Pick a review date in the future.",
};

function renderDraft(d) {
  const local = store.draft(d.id);
  const state = {
    title: local?.title ?? d.title,
    description: local?.description ?? d.description,
    phase1: structuredClone(local?.phase1 ?? d.phase1),
  };
  const p = state.phase1;
  if (p.options_considered.length < 2) p.options_considered.push(...Array(2 - p.options_considered.length).fill(""));
  if (!p.assumptions.length) p.assumptions.push("");
  let step = stepMemory.get(d.id) ?? 0;
  let saveTimer = null;
  let saving = Promise.resolve();
  let dirty = !!local;
  // The server version these edits are based on (CHAOS-2: never overwrite newer edits).
  let base = local?.base_version ?? d.version ?? 0;
  let resolving = false;

  const view = frame({ title: "Draft", tabs: false, left: backLink("#/", "Back to the log") });

  const payload = () => ({
    title: state.title.trim() || d.title,
    description: state.description,
    phase1: { ...p, options_considered: clean(p.options_considered), assumptions: clean(p.assumptions) },
    base_version: base,
  });

  function setSaved(text) {
    const el = $("#saved-state");
    if (el) el.textContent = text;
  }

  async function pushToServer({ leaving = false } = {}) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!dirty || resolving) return;
    if (!app.online) { setSaved("Saved on this phone only. It syncs when you're back online."); return; }
    const snapshot = store.draft(d.id);
    setSaved("Saving…");
    try {
      const fresh = await api.put(`/api/decisions/${d.id}/draft`, payload());
      base = fresh.version;
      if (store.draft(d.id)?.saved_at === snapshot?.saved_at) {
        store.clearDraft(d.id);
        dirty = false;
      } else {
        // More was typed while saving: keep it, now based on the version just saved.
        store.saveDraft(d.id, payload());
      }
      Object.assign(d, fresh);
      store.saveDecision(fresh);
      setSaved(dirty ? "Saving…" : "Saved");
    } catch (e) {
      if (e.code === "stale") {
        store.markConflict(d.id);
        if (!leaving) await resolveConflict(e.data?.decision);
      } else if (e.offline && navigator.onLine && !leaving) {
        // A blip while online (UX-9): keep the copy on the phone and try again shortly.
        setSaved("Couldn't reach the server. Trying again in a few seconds…");
        saveTimer = setTimeout(() => { saving = pushToServer(); }, 8000);
      } else {
        setSaved(e.offline ? "Saved on this phone only. It syncs when you're back online." : `Not saved to the server: ${e.message}`);
      }
    }
  }

  /** The draft also changed on another device or tab: let the user pick which version to keep. */
  async function resolveConflict(server) {
    if (!server || resolving) return;
    resolving = true;
    const choice = await sheet({
      title: "This draft changed somewhere else",
      body: `Another device or tab saved a different version (“${server.title}”, ${fmtTime(server.updated_at)}). Which one do you want to keep? The other is discarded.`,
      actions: [
        { label: "Use the other version", value: "theirs", style: "outline" },
        { label: "Keep this phone's version", value: "mine" },
      ],
    });
    resolving = false;
    const t = document.getElementById("toast");
    if (t && /choose a version/.test(t.textContent)) t.hidden = true; // answered: drop the stale hint
    if (choice === "mine") {
      base = server.version;
      dirty = true;
      store.saveDraft(d.id, payload());
      saving = pushToServer();
      await saving;
    } else if (choice === "theirs") {
      store.clearDraft(d.id);
      dirty = false;
      Object.assign(d, server);
      store.saveDecision(server);
      base = server.version;
      state.title = server.title;
      state.description = server.description;
      for (const k of Object.keys(p)) delete p[k];
      Object.assign(p, structuredClone(server.phase1));
      if (p.options_considered.length < 2) p.options_considered.push(...Array(2 - p.options_considered.length).fill(""));
      if (!p.assumptions.length) p.assumptions.push("");
      draw();
      setSaved("Showing the other version.");
    } else {
      setSaved("Not saved: this draft also changed somewhere else. Open it again to choose a version.");
    }
  }

  function changed() {
    dirty = true;
    store.saveDraft(d.id, payload());
    setSaved(app.online ? "Saving…" : "Saved on this phone only. It syncs when you're back online.");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saving = pushToServer(); }, 700);
    updateStatus();
  }

  app.leave = () => {
    if (saveTimer) { clearTimeout(saveTimer); pushToServer({ leaving: true }); }
  };

  function stepDone(i) {
    const c = checks(p);
    return STEP_CHECKS[i].every((k) => c[k]);
  }

  function updateStatus() {
    const c = checks(p);
    const done = Object.values(c).filter(Boolean).length;
    $("#progress-text").textContent = `${done} of 7 done`;
    $("#progress-bar").style.width = `${(done / 7) * 100}%`;
    $$("[data-step]", view).forEach((b) => {
      const i = Number(b.dataset.step);
      b.querySelector(".tick").textContent = stepDone(i) ? "✓" : "";
      // The accessible name starts with the visible word, so voice control ("tap Judging") works (DES-16).
      b.setAttribute("aria-label", `${STEPS[i].short}, step ${i + 1}: ${STEPS[i].name}${stepDone(i) ? ", done" : ""}`);
    });
    const missing = Object.entries(c).filter(([, ok]) => !ok).map(([k]) => MISSING[k]);
    const lockArea = $("#lock-area");
    if (lockArea) {
      lockArea.querySelector(".problems").innerHTML = missing.map((m) => `<li>${esc(m)}</li>`).join("");
      lockArea.querySelector(".still").hidden = missing.length === 0;
      $("#lock-btn").disabled = missing.length > 0;
    }
  }

  function listEditor(key, label, { radio = false, placeholder = "" } = {}) {
    const items = p[key];
    return `<div class="list" data-list="${key}">
      ${items.map((v, i) => `<div class="list-row${radio ? "" : " plain"}">
        ${radio ? `<label class="radio-hit"><input type="radio" name="chosen" value="${i}" ${v && v === p.chosen_option ? "checked" : ""} aria-label="I chose option ${i + 1}"></label>` : ""}
        <input type="text" value="${esc(v)}" data-index="${i}" aria-label="${esc(label)} ${i + 1}" placeholder="${esc(placeholder)}" maxlength="5000">
        <button type="button" class="remove" data-remove="${i}" aria-label="Remove ${esc(label.toLowerCase())} ${i + 1}" ${items.length <= (radio ? 2 : 1) ? "disabled" : ""}>×</button>
      </div>`).join("")}
      <button type="button" class="link-btn" data-add="${key}">Add ${esc(label.toLowerCase())}</button>
    </div>`;
  }

  function stepBody() {
    if (step === 0) {
      return `
        <div class="field">
          <label class="field-label" for="f-title">Short title</label>
          <input id="f-title" type="text" value="${esc(state.title)}" maxlength="200">
        </div>
        <div class="field">
          <label class="field-label" for="f-statement">What are you deciding?</label>
          <p class="hint">One or two sentences, in the words you'd use to a friend.</p>
          <textarea maxlength="5000" id="f-statement" data-field="decision_statement">${esc(p.decision_statement)}</textarea>
        </div>
        <div class="field">
          <span class="field-label" id="options-label">Options you considered</span>
          <p class="hint">Include the ones you're turning down. Tap the circle next to the one you chose.</p>
          ${listEditor("options_considered", "Option", { radio: true })}
        </div>
        ${state.description ? `<details class="fold"><summary>Your original note</summary><p class="written">${esc(state.description)}</p></details>` : ""}`;
    }
    if (step === 1) {
      return `
        <div class="field">
          <label class="field-label" for="f-reasoning">Why this option?</label>
          <p class="hint">Your reasoning and the evidence you have today. This is what you'll judge later, not the outcome.</p>
          <textarea maxlength="5000" id="f-reasoning" class="big" data-field="reasoning_and_evidence">${esc(p.reasoning_and_evidence)}</textarea>
        </div>
        <div class="field">
          <span class="field-label">What must be true for this to work?</span>
          <p class="hint">Each assumption gets checked at review time.</p>
          ${listEditor("assumptions", "Assumption")}
        </div>`;
    }
    const months = [[1, "1 month"], [3, "3 months"], [6, "6 months"], [12, "1 year"]];
    return `
      <div class="field">
        <label class="field-label" for="f-success">What does success look like?</label>
        <p class="hint">Something you could check, with a number or a date if you can.</p>
        <textarea maxlength="5000" id="f-success" data-field="success_criteria">${esc(p.success_criteria)}</textarea>
      </div>
      <div class="field">
        <label class="field-label" for="f-downside">If it goes wrong, what's the worst case, and could you live with it?</label>
        <textarea maxlength="5000" id="f-downside" data-field="downside_or_regret_check">${esc(p.downside_or_regret_check)}</textarea>
      </div>
      <div class="field">
        <label class="field-label" for="f-review">When should you look back?</label>
        <p class="hint">Far enough out that the result is clear.</p>
        <input id="f-review" type="date" value="${esc(p.review_date ?? "")}" min="${esc(addMonths(0))}">
        <div class="filters">${months.map(([m, l]) => `<button type="button" class="chip" data-months="${m}">${l}</button>`).join("")}</div>
      </div>`;
  }

  function coachSection() {
    const why = coachUnavailable(d.is_private);
    const ready = app.aiReady(d.is_private);
    return `<section aria-labelledby="coach-h">
      <h2 id="coach-h">Coach</h2>
      ${why ? `<p class="muted">${esc(why)}</p>` : ""}
      ${triageNote(d.triage)}
      ${challengeList(d.challenge)}
      ${ready ? `<div class="actions">
        <button type="button" class="btn btn-outline" id="triage-btn">${d.triage ? "Size it up again" : "Size it up: hat, haircut or tattoo?"}</button>
        <button type="button" class="btn btn-outline" id="challenge-btn">${d.challenge ? "New questions" : "Challenge my thinking"}</button>
        <button type="button" class="btn btn-quiet" id="related-btn">Lessons from similar decisions</button>
      </div><div id="related"></div>` : ""}
    </section>`;
  }

  function draw() {
    if (!view.isConnected) return; // the user has left this screen
    view.innerHTML = `
      <div class="progress"><span id="progress-text" class="nums"></span><span class="progress-bar" aria-hidden="true"><i id="progress-bar"></i></span></div>
      <div class="segmented" role="group" aria-label="Steps">
        ${STEPS.map((s, i) => `<button type="button" data-step="${i}" aria-pressed="${i === step}"><span class="tick" aria-hidden="true"></span>${esc(s.short)}</button>`).join("")}
      </div>
      <h2 id="step-h" tabindex="-1">Step ${step + 1} of 3: ${esc(STEPS[step].name)}</h2>
      <form id="draft-form" novalidate>${stepBody()}</form>
      <p class="saved-state" id="saved-state" role="status" aria-live="polite">${dirty ? (app.online ? "Saving…" : "Saved on this phone only. It syncs when you're back online.") : "Saved"}</p>
      <div class="actions">
        ${step > 0 ? `<button type="button" class="btn btn-outline" id="prev-btn">Back</button>` : ""}
        ${step < 2 ? `<button type="button" class="btn" id="next-btn">Next: ${esc(STEPS[step + 1].name)}</button>` : ""}
      </div>
      ${step === 2 ? `<section id="lock-area" aria-labelledby="lock-h">
        <h2 id="lock-h">Lock it</h2>
        <p>Locking stamps the time and freezes everything above, so later you can't rewrite what you believed.</p>
        <div class="still"><p class="small"><b>Still needed:</b></p><ul class="problems small"></ul></div>
        <button type="button" class="btn btn-lock btn-block" id="lock-btn">${ICONS.lock}Lock decision</button>
      </section>` : ""}
      ${coachSection()}
      <section aria-labelledby="private-h">
        <h2 id="private-h">Privacy</h2>
        <label class="toggle">
          <span><b>Keep private</b><br><span class="small muted">Never sent to Gemini, not even to find similar decisions.</span></span>
<span class="switch-wrap"><span class="switch-state" aria-hidden="true"></span><input type="checkbox" class="switch" role="switch" id="private-toggle" ${d.is_private ? "checked" : ""} ${app.online ? "" : "disabled"}></span>
        </label>
        ${app.online ? "" : `<p class="small muted">Change this when you're online.</p>`}
      </section>
      <div class="actions"><button type="button" class="btn btn-danger" id="delete-btn">Delete draft</button></div>`;
    wire();
    updateStatus();
  }

  function wire() {
    $$("[data-step]", view).forEach((b) => b.addEventListener("click", () => goStep(Number(b.dataset.step))));
    $("#next-btn")?.addEventListener("click", () => goStep(step + 1));
    $("#prev-btn")?.addEventListener("click", () => goStep(step - 1));
    const form = $("#draft-form");
    form.addEventListener("submit", (e) => e.preventDefault());
    form.addEventListener("input", (e) => {
      const t = e.target;
      if (t.id === "f-title") state.title = t.value;
      else if (t.dataset.field) p[t.dataset.field] = t.value;
      else if (t.id === "f-review") p.review_date = t.value || null;
      else if (t.dataset.index !== undefined) {
        const key = t.closest("[data-list]").dataset.list;
        const i = Number(t.dataset.index);
        const was = p[key][i];
        p[key][i] = t.value;
        if (key === "options_considered" && was && was.trim() === p.chosen_option) p.chosen_option = t.value.trim();
      } else return; // radios are handled on "change"
      changed();
    });
    form.addEventListener("change", (e) => {
      if (e.target.name === "chosen") {
        p.chosen_option = (p.options_considered[Number(e.target.value)] ?? "").trim();
        changed();
      }
    });
    form.addEventListener("click", (e) => {
      const add = e.target.closest("[data-add]");
      const rm = e.target.closest("[data-remove]");
      const months = e.target.closest("[data-months]");
      if (add) {
        p[add.dataset.add].push("");
        redrawStep(() => $$(`[data-list="${add.dataset.add}"] input[type=text]`).at(-1)?.focus());
      } else if (rm) {
        const key = rm.closest("[data-list]").dataset.list;
        const [gone] = p[key].splice(Number(rm.dataset.remove), 1);
        if (key === "options_considered" && gone.trim() === p.chosen_option) p.chosen_option = "";
        changed();
        redrawStep();
      } else if (months) {
        p.review_date = addMonths(Number(months.dataset.months));
        $("#f-review").value = p.review_date;
        changed();
      }
    });
    $("#lock-btn")?.addEventListener("click", lock);
    $("#triage-btn")?.addEventListener("click", (e) => coach(e.currentTarget, "triage", "Sizing it up…"));
    $("#challenge-btn")?.addEventListener("click", (e) => coach(e.currentTarget, "challenge", "Thinking of questions…"));
    $("#related-btn")?.addEventListener("click", related);
    $("#private-toggle").addEventListener("change", privacy);
    $("#delete-btn").addEventListener("click", remove);
  }

  function redrawStep(after) {
    $("#draft-form").innerHTML = stepBody();
    updateStatus();
    after?.();
  }

  function goStep(i) {
    step = Math.max(0, Math.min(2, i));
    stepMemory.set(d.id, step);
    draw();
    scrollToEl($("#main"));
    $("#step-h").focus?.();
  }

  async function coach(button, action, label) {
    const done = busy(button, label);
    try {
      if (dirty) { await saving; await pushToServer(); }
      const fresh = await api.post(`/api/decisions/${d.id}/${action}`);
      Object.assign(d, fresh);
      store.saveDecision({ ...d });
      draw();
      scrollToEl($("#coach-h"));
    } catch (e) {
      done();
      toast(e.message, true);
    }
  }

  async function related(e) {
    const done = busy(e.currentTarget, "Looking…");
    try {
      const r = await api.get(`/api/decisions/${d.id}/related`);
      $("#related").innerHTML = r.lessons.length
        ? `<ul class="wisdom-list">${r.lessons.map((l) => `<li><blockquote>${esc(l.wisdom_rule || "No rule recorded.")}</blockquote><a href="#/d/${esc(l.decision_id)}">From “${esc(l.title)}”</a></li>`).join("")}</ul>`
        : `<p class="muted">No similar reviewed decisions yet (${esc(r.method)}).</p>`;
    } catch (ex) {
      toast(ex.message, true);
    }
    done();
  }

  async function privacy(e) {
    const on = e.target.checked;
    if (!on) {
      // Making a decision visible to the coach is the risky direction: confirm it (CHAOS-1).
      e.target.checked = true;
      const ok = await confirmSheet({
        title: "Let the coach see this decision?",
        body: "Turning off Keep private lets Gemini read it, for coaching, the audit and finding similar decisions.",
        ok: "Turn off Keep private",
      });
      if (!ok) return;
      e.target.checked = false;
    }
    try {
      const fresh = await api.put(`/api/decisions/${d.id}/privacy`, { is_private: on });
      Object.assign(d, fresh);
      store.saveDecision({ ...d });
      toast(on ? "Private. The coach won't see this decision." : "No longer private.");
      draw();
    } catch (ex) {
      e.target.checked = !on;
      toast(ex.message, true);
    }
  }

  async function remove() {
    const ok = await confirmSheet({ title: "Delete this draft?", body: "It's gone for good. Only drafts can be deleted; locked decisions stay in the log.", ok: "Delete draft", style: "danger" });
    if (!ok) return;
    if (!app.online) { toast("You're offline. Delete it when you're back online.", true); return; }
    clearTimeout(saveTimer);
    saveTimer = null;
    dirty = false;
    try {
      await api.del(`/api/decisions/${d.id}`);
      store.forgetDecision(d.id);
      toast("Draft deleted.");
      app.go("#/", { replace: true });
    } catch (ex) {
      toast(ex.message, true);
    }
  }

  async function lock() {
    if (!app.online) {
      await sheet({
        title: "Locking needs a connection",
        body: "The server records the official time a decision is locked, so it can't be done offline. Your draft is saved on this phone. Lock it when you're back online.",
        actions: [{ label: "OK", value: "ok" }],
      });
      return;
    }
    const ok = await confirmSheet({
      title: "Lock this decision?",
      body: `Everything you've written is frozen with today's time stamp. You'll review it on ${fmtDay(p.review_date)}.`,
      ok: "Lock it",
      style: "lock",
    });
    if (!ok) return;
    const done = busy($("#lock-btn"), "Locking…");
    const here = location.hash;
    const finish = (locked) => {
      store.clearDraft(d.id);
      store.saveDecision(locked);
      app.leave = null;
      if (location.hash === here) renderLocked(locked, true);
    };
    try {
      if (dirty) { await saving; await pushToServer(); }
      if (dirty) {
        const why = $("#saved-state")?.textContent || "";
        throw new Error(why.startsWith("Not saved") ? why.replace(/^Not saved to the server: /, "Can't lock yet: ") : "Your latest changes aren't on the server yet. Try again in a moment.");
      }
      finish(await api.post(`/api/decisions/${d.id}/lock`));
    } catch (ex) {
      done();
      // The lock may have reached the server even though the reply was lost (CHAOS-3): check.
      if (ex.offline || ex.status === 409) {
        try {
          const now = await api.get(`/api/decisions/${d.id}`);
          if (now.status !== "DRAFT") return finish(now);
        } catch { /* still unreachable */ }
      }
      toast(ex.offline ? "The connection dropped before locking. Your draft is safe; try again." : ex.message, true);
    }
  }

  draw();
  // A background sync found that this draft changed elsewhere: ask now, with the server copy at hand.
  if (local?.conflict && app.online) resolveConflict(d);
}

// ---------- locked, waiting for the review date ----------

function renderLocked(d, justLocked = false) {
  const view = frame({ title: "Locked", tabs: false, left: backLink("#/", "Back to the log") });
  const days = daysUntil(d.review_date);
  view.innerHTML = `
    ${justLocked ? `<div class="note"><p><b>It's on the record.</b> Come back ${esc(relDays(days))}, on ${esc(fmtDay(d.review_date))}, and see how it turned out. The log shows it under “Ready to review” when the day comes.</p></div>` : ""}
    <h2>${esc(d.title)}</h2>
    ${lockedStamp(d)}
    <p class="muted">${impactChip(d.impact_type)} Review ${esc(relDays(days))}, on ${esc(fmtDay(d.review_date))}.</p>
    ${record(d)}
    ${triageNote(d.triage)}
    ${d.challenge ? `<h3>Questions the coach asked</h3>${challengeList(d.challenge)}` : ""}
    <div class="actions"><button type="button" class="btn btn-outline" id="early-btn">Review it now</button></div>`;
  $("#early-btn").addEventListener("click", async (e) => {
    const ok = await confirmSheet({ title: "Review it early?", body: "Do this only if the outcome is already clear. Reviewing too soon can make a good decision look bad.", ok: "Start the review" });
    if (!ok) return;
    if (!app.online) { toast("You're offline. Start the review when you're back online.", true); return; }
    const done = busy(e.target, "Opening…");
    try {
      const fresh = await api.post(`/api/decisions/${d.id}/start-review`);
      store.saveDecision(fresh);
      app.go(`#/d/${d.id}/reflect`, { replace: true });
    } catch (ex) {
      done();
      toast(ex.message, true);
    }
  });
}

// ---------- review: Original | Reflect | Audit ----------

function emptyPhase2(d) {
  return {
    actual_outcome: "",
    assumption_audit: d.phase1.assumptions.map((a) => ({ assumption: a, held: null, note: "" })),
    blind_spots: "",
    process_improvements: "",
    would_decide_again: null,
    would_decide_again_note: "",
  };
}

function reflectProblems(r, d) {
  const out = [];
  if (!r.actual_outcome.trim()) out.push("Describe what actually happened.");
  if (r.assumption_audit.some((a) => a.held === null) || r.assumption_audit.length < d.phase1.assumptions.length) out.push("Mark every assumption as held or not.");
  if (!r.blind_spots.trim()) out.push("Note what you missed (write “nothing” if truly nothing).");
  if (!r.process_improvements.trim()) out.push("Write what you'd change about your process next time.");
  if (r.would_decide_again === null) out.push("Say whether you'd make the same call again.");
  return out;
}

function renderReview(d, tabParam) {
  const completed = d.status === "COMPLETED";
  const tab = tabParam ?? (completed ? "audit" : "reflect");
  const view = frame({ title: completed ? "Reviewed" : "Review", tabs: false, left: backLink("#/", "Back to the log") });
  const tabs = [["original", "Original"], ["reflect", "Reflect"], ["audit", "Audit"]];
  view.innerHTML = `
    <h2>${esc(d.title)}</h2>
    <nav class="segmented" aria-label="Review">
      ${tabs.map(([k, l]) => `<button type="button" data-tab="${k}"${tab === k ? ' aria-current="page"' : ""} ${k === "audit" && !completed ? 'disabled aria-describedby="audit-later"' : ""}>${l}</button>`).join("")}
    </nav>
    ${completed ? "" : `<p class="small muted" id="audit-later">The audit opens after you complete the review.</p>`}
    <div id="tab-panel"></div>`;
  $$("[data-tab]", view).forEach((b) => b.addEventListener("click", () => app.go(`#/d/${d.id}/${b.dataset.tab}`, { replace: true })));
  const panel = $("#tab-panel");
  if (tab === "original") {
    panel.innerHTML = `${lockedStamp(d)}${record(d)}${triageNote(d.triage)}`;
  } else if (tab === "reflect") {
    if (completed) panel.innerHTML = reflectionRecord(d);
    else reflectForm(d, panel);
  } else {
    auditPanel(d, panel);
  }
}

function reflectionRecord(d) {
  const r = d.phase2;
  if (!r) return `<p class="muted">No reflection recorded.</p>`;
  const block = (label, value) => (value ? `<dt>${esc(label)}</dt><dd class="written">${esc(value)}</dd>` : "");
  return `<p class="lock-stamp">${ICONS.lock}Reviewed ${esc(fmtTime(d.completed_at))}.</p>
    <div class="locked-record"><dl class="record">
      ${block("What actually happened", r.actual_outcome)}
      <dt>Assumptions</dt><dd><ul>${r.assumption_audit.map((a) => `<li><b>${a.held ? "Held" : "Didn't hold"}:</b> ${esc(a.assumption)}${a.note ? `<br><span class="muted">${esc(a.note)}</span>` : ""}</li>`).join("")}</ul></dd>
      ${block("What you missed", r.blind_spots)}
      ${block("What you'd change about the process", r.process_improvements)}
      <dt>Same call again?</dt><dd class="written">${r.would_decide_again ? "Yes" : "No"}${r.would_decide_again_note ? `. ${esc(r.would_decide_again_note)}` : ""}</dd>
    </dl></div>`;
}

function yesNo(name, value, yes, no, label) {
  return `<div class="segmented" role="radiogroup" aria-label="${esc(label)}">
    <label><input type="radio" name="${esc(name)}" value="yes" ${value === true ? "checked" : ""}>${esc(yes)}</label>
    <label><input type="radio" name="${esc(name)}" value="no" ${value === false ? "checked" : ""}>${esc(no)}</label>
  </div>`;
}

function reflectForm(d, panel) {
  const saved = store.reflection(d.id)?.phase2;
  const r = saved ?? emptyPhase2(d);
  // Keep the audit rows in step with the locked assumptions.
  r.assumption_audit = d.phase1.assumptions.map((a, i) => r.assumption_audit[i]?.assumption === a ? r.assumption_audit[i] : { assumption: a, held: null, note: "" });

  panel.innerHTML = `
    <p class="lede">Before you read your old reasoning, write down what happened.</p>
    <p class="small muted" id="reflect-saved" role="status" aria-live="polite">${saved || !app.online ? "Saved on this phone only until you complete the review." : "Saved on this phone as you type. It's sent when you complete the review."}</p>
    <form id="reflect-form" novalidate>
      <div class="field">
        <label class="field-label" for="r-outcome">What actually happened?</label>
        <textarea maxlength="5000" id="r-outcome" class="big" data-field="actual_outcome">${esc(r.actual_outcome)}</textarea>
      </div>
      <div class="field">
        <span class="field-label">Did your assumptions hold?</span>
        ${r.assumption_audit.map((a, i) => `<div class="assumption-check">
          <p class="a-text">${esc(a.assumption)}</p>
          ${yesNo(`held-${i}`, a.held, "Held", "Didn't hold", `Assumption ${i + 1}`)}
          <input type="text" data-note="${i}" value="${esc(a.note)}" aria-label="Note on assumption ${i + 1}" placeholder="What happened with it? (optional)">
        </div>`).join("")}
      </div>
      <div class="field">
        <label class="field-label" for="r-blind">What did you miss?</label>
        <p class="hint">Something you didn't consider at the time.</p>
        <textarea maxlength="5000" id="r-blind" data-field="blind_spots">${esc(r.blind_spots)}</textarea>
      </div>
      <div class="field">
        <label class="field-label" for="r-process">What would you change about how you decided?</label>
        <p class="hint">About the process, not the result.</p>
        <textarea maxlength="5000" id="r-process" data-field="process_improvements">${esc(r.process_improvements)}</textarea>
      </div>
      <div class="field">
        <span class="field-label">Knowing only what you knew then, would you make the same call?</span>
        ${yesNo("again", r.would_decide_again, "Yes", "No", "Same call again")}
        <input type="text" data-field="would_decide_again_note" value="${esc(r.would_decide_again_note)}" aria-label="Why?" placeholder="Why? (optional)">
      </div>
      <div class="still small"><p><b>Still needed:</b></p><ul class="problems" id="reflect-problems"></ul></div>
      <button type="submit" class="btn btn-lock btn-block" id="complete-btn">${ICONS.lock}Complete the review</button>
    </form>`;

  const form = $("#reflect-form");
  const update = () => {
    const problems = reflectProblems(r, d);
    $("#reflect-problems").innerHTML = problems.map((x) => `<li>${esc(x)}</li>`).join("");
    $(".still", panel).hidden = problems.length === 0;
    $("#complete-btn").disabled = problems.length > 0;
  };
  const save = () => {
    store.saveReflection(d.id, r);
    $("#reflect-saved").textContent = "Saved on this phone only until you complete the review.";
    update();
  };
  form.addEventListener("input", (e) => {
    const t = e.target;
    if (t.dataset.field) r[t.dataset.field] = t.value;
    else if (t.dataset.note !== undefined) r.assumption_audit[Number(t.dataset.note)].note = t.value;
    else return;
    save();
  });
  form.addEventListener("change", (e) => {
    const t = e.target;
    if (t.type !== "radio") return;
    if (t.name === "again") r.would_decide_again = t.value === "yes";
    else r.assumption_audit[Number(t.name.slice(5))].held = t.value === "yes";
    save();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (reflectProblems(r, d).length) return;
    if (!app.online) {
      await sheet({ title: "Completing needs a connection", body: "Your reflection is saved on this phone. Complete the review when you're back online.", actions: [{ label: "OK", value: "ok" }] });
      return;
    }
    const ok = await confirmSheet({ title: "Complete the review?", body: "Your reflection is locked too. Then the coach checks how much was your process and how much was luck.", ok: "Complete it", style: "lock" });
    if (!ok) return;
    const done = busy($("#complete-btn"), app.aiReady(d.is_private) ? "Completing, then auditing…" : "Completing…");
    const here = location.hash;
    const finish = (decision, auditError) => {
      store.clearReflection(d.id);
      store.saveDecision(decision);
      if (auditError) toast(`Review saved. No audit: ${auditError}`, true);
      if (location.hash === here) app.go(`#/d/${d.id}/audit`, { replace: true });
    };
    try {
      const res = await api.post(`/api/decisions/${d.id}/complete`, { phase2: r });
      finish(res.decision, res.audit_error);
    } catch (ex) {
      done();
      // The review may have been saved even though the reply was lost (CHAOS-3): check.
      if (ex.offline || ex.status === 409) {
        try {
          const now = await api.get(`/api/decisions/${d.id}`);
          if (now.status === "COMPLETED") return finish(now, null);
        } catch { /* still unreachable */ }
      }
      toast(ex.offline ? "The connection dropped. Your reflection is saved on this phone; try again." : ex.message, true);
    }
  });
  update();
}

function quadrantGrid(a) {
  const here = QUADRANTS[a.quadrant];
  const cells = [["earned_win"], ["bad_break"], ["dumb_luck"], ["deserved_loss"]];
  return `<div class="quadrant ${here ? "" : "is-mixed"}" role="img" aria-label="${esc(here ? `${here.name}: ${here.sub}` : "Mixed: no single quadrant fits")}">
    <div class="axis-x" aria-hidden="true"><span>Good outcome</span><span>Bad outcome</span></div>
    <div class="axis-y" aria-hidden="true"><span>Sound process</span><span>Flawed process</span></div>
    ${cells.map(([k]) => `<div class="cell ${a.quadrant === k ? "is-here" : ""}" aria-hidden="true">${esc(QUADRANTS[k].name)}</div>`).join("")}
  </div>`;
}

const RESULTING = {
  taking_credit_for_luck: "You may be taking credit for luck.",
  blaming_self_for_bad_luck: "You may be blaming yourself for bad luck.",
};

function auditPanel(d, panel) {
  const a = d.audit;
  if (!a) {
    const why = coachUnavailable(d.is_private);
    panel.innerHTML = `<div class="note note-pencil"><p>No audit yet. ${esc(why)}</p></div>
      ${app.aiReady(d.is_private) ? `<button type="button" class="btn" id="audit-btn">Run the audit</button>` : ""}`;
    $("#audit-btn")?.addEventListener("click", async (e) => {
      const done = busy(e.target, "Auditing…");
      try {
        const fresh = await api.post(`/api/decisions/${d.id}/audit`);
        store.saveDecision(fresh);
        renderReview(fresh, "audit");
      } catch (ex) {
        done();
        toast(ex.message, true);
      }
    });
    return;
  }
  const here = QUADRANTS[a.quadrant];
  panel.innerHTML = `
    <h3>${esc(here ? here.name : "Mixed")}</h3>
    <p class="muted">${esc(here ? here.sub : "Partly process, partly luck, with no clean split.")}</p>
    ${quadrantGrid(a)}
    ${a.resulting_flag !== "none" ? `<div class="note note-warn"><p><b>${esc(RESULTING[a.resulting_flag] ?? "")}</b></p><p>${esc(a.resulting_explanation)}</p></div>` : ""}
    <h3>Your process</h3><p class="written">${esc(a.process_assessment)}</p>
    <h3>Luck</h3><p class="written">${esc(a.luck_assessment)}</p>
    ${a.key_lessons.length ? `<h3>Lessons</h3><ul class="questions">${a.key_lessons.map((l) => `<li class="q">${esc(l)}</li>`).join("")}</ul>` : ""}
    <h3>Rule to keep</h3>
    <blockquote class="wisdom-rule">${esc(a.wisdom_rule)}</blockquote>
    <p class="small muted">Saved to your Wisdom tab.</p>`;
}
