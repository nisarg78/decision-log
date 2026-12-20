// App shell: sign-in, the three tabs (Log, Ask, Wisdom), hash routing, offline handling.
import { api } from "./api.js";
import { store, syncDrafts } from "./store.js";
import { $, esc, toast, ICONS, busy } from "./util.js";
import { renderLog, renderNew } from "./log.js";
import { renderDecision } from "./decision.js";
import { renderAsk } from "./ask.js";
import { renderWisdom, renderSettings } from "./wisdom.js";

const root = $("#app");

export const app = {
  settings: store.settings() ?? { ai_enabled: true, default_tier: "balanced", gemini_key_configured: false },
  online: navigator.onLine,
  /** Cleanup for the current screen (timers, pending saves). */
  leave: null,
  /** Bumped on every route change; a view that finishes loading after the user moved on checks it (CHAOS-4). */
  seq: 0,
  /** How many in-app screens are behind this one in the browser history. */
  depth: 0,
  /** Go to a screen. `replace` swaps the current history entry instead of adding one (UX-3). */
  go(hash, { replace = false } = {}) {
    if (location.hash === hash) return route();
    if (replace) {
      replacing = true;
      location.replace(hash);
    } else {
      location.hash = hash;
    }
  },
  async refreshSettings() {
    try {
      app.settings = await api.get("/api/settings");
      store.saveSettings(app.settings);
    } catch { /* keep the cached copy */ }
    return app.settings;
  },
  /** Can the coach be used right now for this decision? */
  aiReady(isPrivate = false) {
    return app.online && !isPrivate && app.settings.ai_enabled && app.settings.gemini_key_configured;
  },
};

const TABS = [
  { id: "log", href: "#/", label: "Log", icon: ICONS.list },
  { id: "ask", href: "#/ask", label: "Ask", icon: ICONS.chat },
  { id: "wisdom", href: "#/wisdom", label: "Wisdom", icon: ICONS.bulb },
];

/**
 * Draw the frame of a screen. `left`/`right` are HTML for the top bar. Returns the <main>.
 */
export function frame({ title, tab = null, left = "", right = "", tabs = true }) {
  // A new screen starts at the top (the browser would otherwise keep the last screen's scroll).
  window.scrollTo(0, 0);
  document.title = title === "Decision Log" ? title : `${title} – Decision Log`;
  root.innerHTML = `
    <header class="topbar">
      <div class="left">${left}</div>
      <h1>${esc(title)}</h1>
      <div class="right">${right}</div>
    </header>
    <main id="main" class="${tabs ? "" : "no-tabs"}" tabindex="-1">
      ${app.online ? "" : `<p class="banner" role="status">Offline: what you type is saved on this phone only and syncs when you're back.</p>`}
      <div id="view"></div>
    </main>
    ${tabs ? `<nav class="tabbar" aria-label="Sections">${TABS.map((t) => `<a href="${t.href}"${t.id === tab ? ' aria-current="page"' : ""}>${t.icon}<span>${t.label}</span></a>`).join("")}</nav>` : ""}`;
  return $("#view");
}

/** Back arrow: goes back in history when the previous screen is in the app, else to `href`. */
export const backLink = (href = "#/", label = "Back") =>
  `<a class="icon-btn" href="${href}" data-back aria-label="${esc(label)}">${ICONS.back}</a>`;

let replacing = false;
document.addEventListener("click", (e) => {
  const back = e.target.closest?.("a[data-back]");
  if (back && app.depth > 0) {
    e.preventDefault();
    history.back();
  }
});

function renderSignIn() {
  root.innerHTML = `
    <main class="signin">
      <form id="signin" novalidate>
        <h1>Decision Log</h1>
        <p class="lede">Write down why you decided, before you know how it turns out.</p>
        <div class="field">
          <label class="field-label" for="passphrase">Passphrase</label>
          <input id="passphrase" name="passphrase" type="password" autocomplete="current-password" required>
        </div>
        <p class="form-error" id="signin-error" role="alert"></p>
        <button class="btn btn-block" type="submit">Unlock</button>
        <p class="small muted">This phone stays signed in for 180 days.</p>
      </form>
    </main>`;
  const form = $("#signin");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#signin-error");
    const field = $("#passphrase");
    err.textContent = "";
    field.removeAttribute("aria-invalid");
    if (!field.value) {
      // Don't send an empty passphrase to the server (and count it as a wrong guess) (UX-10).
      err.textContent = "Type your passphrase.";
      field.setAttribute("aria-invalid", "true");
      field.focus();
      return;
    }
    const done = busy(form.querySelector("button"), "Unlocking…");
    try {
      await api.post("/api/auth/login", { passphrase: $("#passphrase").value });
      store.signedIn = true;
      await app.refreshSettings();
      app.go("#/");
    } catch (ex) {
      err.textContent = ex.message;
      field.setAttribute("aria-invalid", "true");
      done();
      field.select();
    }
  });
  $("#passphrase").focus();
}

const ROUTES = [
  [/^#?\/?$/, () => renderLog()],
  [/^#\/new$/, () => renderNew()],
  [/^#\/d\/([0-9a-fA-F-]{36})(?:\/(original|reflect|audit))?$/, (m) => renderDecision(m[1], m[2])],
  [/^#\/ask(?:\/([0-9a-fA-F-]{36}))?$/, (m) => renderAsk(m[1])],
  [/^#\/wisdom$/, () => renderWisdom()],
  [/^#\/settings$/, () => renderSettings()],
];

async function route() {
  app.seq++;
  if (app.leave) {
    try { app.leave(); } catch { /* ignore */ }
    app.leave = null;
  }
  if (!store.signedIn) return renderSignIn();
  const hash = location.hash || "#/";
  for (const [pattern, view] of ROUTES) {
    const m = hash.match(pattern);
    if (m) {
      const seq = app.seq;
      try {
        await view(m);
        // Move focus to the new screen so keyboard and screen-reader users start there (DES-4).
        if (seq === app.seq && !document.querySelector("dialog[open]")) $("#main")?.focus({ preventScroll: true });
      } catch (e) {
        if (e.status === 401) return;
        frame({ title: "Something went wrong" }).innerHTML = `<div class="note note-warn"><p>${esc(e.message)}</p><p><a href="#/">Back to the log</a></p></div>`;
      }
      return;
    }
  }
  app.go("#/");
}

if (history.state?.depth === undefined) history.replaceState({ depth: 0 }, "");
app.depth = history.state.depth;
window.addEventListener("hashchange", () => {
  // New entries get depth + 1; replaced ones keep it; entries we return to remember theirs.
  if (history.state?.depth === undefined) history.replaceState({ depth: replacing ? app.depth : app.depth + 1 }, "");
  replacing = false;
  app.depth = history.state.depth;
  route();
});
window.addEventListener("signed-out", () => {
  store.signedIn = false;
  renderSignIn();
});

function setOnline(online) {
  if (app.online === online) return;
  app.online = online;
  if (online) {
    syncDrafts().then(({ sent: n, conflicts }) => {
      if (conflicts) toast(conflicts === 1 ? "Back online. One draft also changed somewhere else; open it to choose a version." : `Back online. ${conflicts} drafts also changed somewhere else; open them to choose.`, true);
      else if (n) toast(n === 1 ? "Back online. Your draft is synced." : `Back online. ${n} drafts synced.`);
      route();
    });
  } else {
    route(); // the offline banner explains it; no extra toast on top (DES-11)
  }
}
window.addEventListener("online", () => setOnline(true));
window.addEventListener("offline", () => setOnline(false));

async function boot() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* the app still works without it */ });
  }
  // Only ask the server about the session when this phone doesn't think it's signed in. When it
  // does, the first API call answers 401 if the session has gone, which shows the sign-in screen.
  if (app.online && !store.signedIn) {
    try {
      store.signedIn = (await api.get("/api/auth/session")).authenticated;
    } catch (e) {
      if (e.offline) app.online = false;
    }
  }
  route();
  if (app.online && store.signedIn) {
    // In parallel with the first screen, not before it (PERF-05).
    app.refreshSettings();
    syncDrafts().then(({ sent, conflicts }) => {
      const onLog = (location.hash || "#/") === "#/";
      if ((sent || conflicts) && onLog) route();
      if (conflicts) toast("A draft also changed somewhere else; open it to choose a version.", true);
    }).catch(() => { /* retried on the next reconnect */ });
  }
}

boot();
