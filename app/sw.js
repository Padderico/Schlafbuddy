/* Schlafbuddy – Service Worker.
   App-Code kommt frisch aus dem Netz; der Speicher auf dem Handy ist nur der Rückfall ohne Netz
   oder bei sehr langsamem WLAN. Die Schlafdaten (api.github.com) laufen nie über diesen Speicher. */
const VERSION = "schlafbuddy-2";
const SCOPE = new URL(self.registration.scope).pathname.split("/")[1] || "";
const CACHE = `${VERSION}@${SCOPE}`;
const SHELL = ["./", "index.html", "app.css", "app.js", "model.js", "manifest.webmanifest", "vendor/qrcode.mjs", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "fonts/literata.woff2", "fonts/atkinson-hyperlegible-next.woff2"];
const SLOW_MS = 4000;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => Promise.all(SHELL.map((u) => fetch(u, { cache: "no-cache" }).then((r) => (r.ok ? c.put(u, r) : null)).catch(() => null))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("schlafbuddy-") && k !== CACHE && k.endsWith(`@${SCOPE}`)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function networkFirst(url, fallbackUrl) {
  const net = fetch(url, { cache: "no-cache", credentials: "same-origin" }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(url, copy)); }
    return res;
  });
  const stored = caches.match(url, { ignoreSearch: true }).then((hit) => hit || (fallbackUrl ? caches.match(fallbackUrl) : undefined));
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done && r) { done = true; resolve(r); } };
    const slow = setTimeout(() => stored.then(finish), SLOW_MS);
    net.then((res) => { clearTimeout(slow); if (res.ok || done) finish(res); else stored.then((hit) => finish(hit || res)); })
      .catch(() => { clearTimeout(slow); stored.then((hit) => { if (!done) { done = true; resolve(hit || Response.error()); } }); });
  });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/\/(icons|fonts)\//.test(url.pathname)) { e.respondWith(caches.match(req).then((hit) => hit || fetch(req))); return; }
  url.hash = "";
  e.respondWith(networkFirst(url.href, req.mode === "navigate" ? "index.html" : null));
});
