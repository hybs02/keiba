// 電波が無い時に、前に開いた画面を出すための控え。つながる時はいつもネットを先に見る。
// 予測の控えは app.js が置く（解けたファイルだけを残し、古い予測を出している時にそう知らせるため）。
const CACHE = "keiba-v1";
const SHELL = ["./", "app.js", "style.css", "icon-192.png", "apple-touch-icon.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.endsWith("/view.enc")) return;
  const key = e.request.mode === "navigate" ? "./" : e.request;
  e.respondWith(fetch(e.request, { cache: "no-store" }).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
    return r;
  }).catch(() => caches.match(key).then((hit) => hit || Response.error())));
});
