// Small shared helpers: escaping, dates, toasts, the bottom sheet, busy buttons, scrolling.

export function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addMonths(months) {
  const d = new Date();
  d.setMonth(d.getMonth() + months);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dayDate(isoDay) {
  if (!isoDay) return null;
  const [y, m, d] = isoDay.split("-").map(Number);
  return new Date(y, m - 1, d);
}

const dayFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export const fmtDay = (isoDay) => (isoDay ? dayFmt.format(dayDate(isoDay)) : "");
/** The phone's own calendar day for a server timestamp (UTC), e.g. a lock time (UX-1). */
export const fmtDateOf = (iso) => (iso ? dayFmt.format(new Date(iso)) : "");

/**
 * The 7 parts a draft needs before it can be locked: the same rules as the server's
 * lockProblems()/lockProgress() in src/decisions.ts (REL-004). Returns { key: done }.
 */
export function lockChecks(p, today = localToday()) {
  const options = p.options_considered.map((x) => x.trim()).filter(Boolean);
  return {
    statement: !!p.decision_statement.trim(),
    options: options.length >= 2 && !!p.chosen_option && options.includes(p.chosen_option),
    reasoning: !!p.reasoning_and_evidence.trim(),
    assumptions: p.assumptions.some((x) => x.trim()),
    success: !!p.success_criteria.trim(),
    downside: !!p.downside_or_regret_check.trim(),
    review: !!p.review_date && p.review_date > today,
  };
}
export const lockDone = (p) => Object.values(lockChecks(p)).filter(Boolean).length;
export const fmtTime = (iso) => (iso ? timeFmt.format(new Date(iso)) : "");

export function daysUntil(isoDay) {
  const t = dayDate(isoDay);
  if (!t) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((t - today) / 86_400_000);
}

export function relDays(n) {
  if (n === null) return "";
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n > 1 && n < 60) return `in ${n} days`;
  if (n >= 60) return `in about ${Math.round(n / 30)} months`;
  return n === -1 ? "yesterday" : `${-n} days ago`;
}

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function scrollToEl(el) {
  if (el) el.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
}

let toastTimer;
export function toast(message, isError = false) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.toggle("is-error", isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 2600);
}

/**
 * Bottom sheet (never window.confirm). Resolves with the value of the button pressed, or null.
 * `actions`: [{ label, value, style: "primary" | "lock" | "danger" | "quiet" }]
 */
export function sheet({ title, body = "", html = "", actions = [{ label: "OK", value: "ok", style: "primary" }] }) {
  const dlg = $("#sheet");
  const cls = { primary: "btn", lock: "btn btn-lock", danger: "btn btn-danger", quiet: "btn btn-quiet", outline: "btn btn-outline" };
  dlg.innerHTML = `<form method="dialog">
    <h2 id="sheet-title">${esc(title)}</h2>
    ${body ? `<p>${esc(body)}</p>` : ""}${html}
    <div class="sheet-actions">
      ${actions.map((a) => `<button class="${cls[a.style ?? "primary"]} btn-block" value="${esc(a.value)}">${esc(a.label)}</button>`).join("")}
    </div></form>`;
  // Ghost-tap guard (CHAOS-1): the second tap of a double tap must not confirm a sheet that
  // has just appeared under the finger, nor hit whatever is under a sheet that just closed.
  const openedAt = performance.now();
  const app = document.getElementById("app");
  const shield = () => {
    // Set synchronously: the second click of a double tap arrives before the dialog's close event.
    app.inert = true;
    setTimeout(() => { app.inert = false; }, GHOST_TAP_MS);
  };
  const onClick = (e) => {
    if (!e.target.closest("button")) return;
    if (performance.now() - openedAt < GHOST_TAP_MS) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    shield();
  };
  dlg.addEventListener("click", onClick, true);
  return new Promise((resolve) => {
    dlg.returnValue = "";
    dlg.addEventListener("close", () => {
      dlg.removeEventListener("click", onClick, true);
      if (!app.inert) shield(); // closed with Escape
      resolve(dlg.returnValue || null);
    }, { once: true });
    dlg.showModal();
  });
}

/** How long a sheet ignores taps after it opens, and the page after it closes. */
export const GHOST_TAP_MS = 400;

export async function confirmSheet({ title, body, ok, style = "primary" }) {
  const v = await sheet({ title, body, actions: [{ label: "Cancel", value: "cancel", style: "quiet" }, { label: ok, value: "ok", style }] });
  return v === "ok";
}

export function busy(button, label) {
  if (!button) return () => {};
  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(label)}`;
  return () => { button.disabled = false; button.innerHTML = original; };
}

export const ICONS = {
  lock: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7.5" rx="1.2" fill="currentColor"/><path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18H6z M9 8h6 M9 12h6 M9 16h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  bulb: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z M9.5 19h5 M10.5 21.5h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  threads: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-2-6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
};

export const IMPACT = {
  hat: { label: "Hat", blurb: "Reversible in days" },
  haircut: { label: "Haircut", blurb: "Plays out over months" },
  tattoo: { label: "Tattoo", blurb: "Permanent" },
};

export function impactChip(type) {
  const i = IMPACT[type];
  return i ? `<span class="impact impact-${esc(type)}" title="${esc(i.blurb)}">${esc(i.label)}</span>` : "";
}

// 2x2 luck vs. process grid. Cells: [sound+good, sound+bad, flawed+good, flawed+bad].
export const QUADRANTS = {
  earned_win: { name: "Earned", sub: "Sound process, good outcome", cell: 0 },
  bad_break: { name: "Bad Luck", sub: "Sound process, bad outcome", cell: 1 },
  dumb_luck: { name: "Lucky", sub: "Flawed process, good outcome", cell: 2 },
  deserved_loss: { name: "Lesson", sub: "Flawed process, bad outcome", cell: 3 },
};

export function miniGrid(quadrant) {
  const q = QUADRANTS[quadrant];
  return `<span class="mini-grid" aria-hidden="true">${[0, 1, 2, 3].map((i) => `<i class="${q && q.cell === i ? "on" : ""}"></i>`).join("")}</span>`;
}
