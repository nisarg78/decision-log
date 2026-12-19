// Keeps the app's own files on the phone so it opens without a connection.
// Network first (so updates show up at once), falling back to the saved copy when offline.
// API calls are never cached here: your data on the phone lives in the app's own storage.
const CACHE = "decision-log-v2";
const SHELL = [
  "/",
  "/css/app.css",
  "/js/main.js", "/js/api.js", "/js/util.js", "/js/store.js", "/js/markdown.js",
  "/js/log.js", "/js/decision.js", "/js/ask.js", "/js/wisdom.js",
  "/manifest.webmanifest", "/icon-180.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  const key = req.mode === "navigate" ? "/" : url.pathname;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(key, copy));
        }
        return res;
      })
      .catch(() => caches.match(key).then((hit) => hit ?? Response.error())),
  );
});
