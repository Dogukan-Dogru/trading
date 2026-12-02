// Service worker: lets the app be installed and opened offline with the last data.
// - pages, scripts and API GETs: network first, fall back to the cached copy
// - chart library from the CDN: cache first (it is version-pinned)
const CACHE = "piyasa-v1";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.hostname === "unpkg.com") {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => put(req, res))));
    return;
  }
  // Live data must reflect the real connection, never a cached copy.
  if (url.origin !== location.origin || url.pathname === "/ws" || url.pathname === "/api/live") return;

  e.respondWith(
    fetch(req)
      .then((res) => (res.ok ? put(req, res) : res))
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === "navigate" ? caches.match("/") : Response.error()))),
  );
});

function put(req, res) {
  const copy = res.clone();
  caches.open(CACHE).then((c) => c.put(req, copy));
  return res;
}
