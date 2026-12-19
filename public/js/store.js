// What the phone keeps for itself: unsynced draft edits, in-progress reflections, and the last
// copy of your decisions, so the app opens and your typing survives without a connection.
// Locking and completing always need the server, which records the official timestamps.
import { api } from "./api.js";

const P = "dl:";

function read(key, fallback = null) {
  try {
    const raw = localStorage.getItem(P + key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}
function write(key, value) {
  try {
    localStorage.setItem(P + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
function remove(key) {
  try { localStorage.removeItem(P + key); } catch { /* storage unavailable */ }
}

export const store = {
  get signedIn() { return read("signed_in", false); },
  set signedIn(v) { if (v) write("signed_in", true); else remove("signed_in"); },

  settings: () => read("settings"),
  saveSettings: (s) => write("settings", s),

  list: () => read("list", []),
  saveList: (items) => write("list", items),
  decision: (id) => read(`d:${id}`) ?? store.list().find((d) => d.id === id) ?? null,
  saveDecision(d) {
    write(`d:${d.id}`, d);
    const list = store.list();
    const i = list.findIndex((x) => x.id === d.id);
    if (i >= 0) list[i] = d; else list.unshift(d);
    store.saveList(list);
  },
  forgetDecision(id) {
    remove(`d:${id}`);
    remove(`draft:${id}`);
    remove(`reflect:${id}`);
    store.saveList(store.list().filter((d) => d.id !== id));
  },

  /** Draft edits not yet on the server: { title, description, phase1, saved_at } */
  draft: (id) => read(`draft:${id}`),
  saveDraft: (id, draft) => write(`draft:${id}`, { ...draft, saved_at: new Date().toISOString() }),
  clearDraft: (id) => remove(`draft:${id}`),
  unsyncedDraftIds() {
    const ids = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(`${P}draft:`)) ids.push(k.slice(P.length + 6));
      }
    } catch { /* storage unavailable */ }
    return ids;
  },

  /** A reflection in progress. It only goes to the server when you complete the review. */
  reflection: (id) => read(`reflect:${id}`),
  saveReflection: (id, phase2) => write(`reflect:${id}`, { phase2, saved_at: new Date().toISOString() }),
  clearReflection: (id) => remove(`reflect:${id}`),

  clearAll() {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(P)) keys.push(k);
      }
      keys.forEach((k) => localStorage.removeItem(k));
    } catch { /* storage unavailable */ }
  },
};

/** Send every unsynced draft to the server. Returns how many were sent. */
export async function syncDrafts() {
  let sent = 0;
  for (const id of store.unsyncedDraftIds()) {
    const draft = store.draft(id);
    if (!draft) continue;
    try {
      const d = await api.put(`/api/decisions/${id}/draft`, { title: draft.title, description: draft.description, phase1: draft.phase1 });
      // Only clear it if nothing new was typed while the request was in flight.
      if (store.draft(id)?.saved_at === draft.saved_at) store.clearDraft(id);
      store.saveDecision(d);
      sent++;
    } catch (e) {
      if (e.offline) break;
      // The server refused it for good (locked elsewhere, deleted): don't retry forever.
      if (e.status === 404 || e.status === 409) store.clearDraft(id);
    }
  }
  return sent;
}
