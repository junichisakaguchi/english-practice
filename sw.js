// Only cache the public UI. Never intercept Auth, RPCs, or other Pages sites.
const prefix = "english-practice-shell-";
const version = prefix + "13";
const urls = [
  "./",
  "index.html",
  "style.css",
  "app.js?v=13",
  "config.js",
  "cloud.js?v=9",
  "activity.js?v=6",
  "sync.js?v=6",
  "vendor.js",
].map((x) => new URL(x, self.registration.scope).href);
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(version)
      .then((cache) =>
        cache.addAll(urls.map((url) => new Request(url, { cache: "reload" }))),
      )
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(prefix) && k !== version)
            .map((k) => caches.delete(k)),
        ),
      ),
  ),
);
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || !urls.includes(e.request.url)) return;
  e.respondWith(
    fetch(e.request, { cache: "no-cache" }).catch(async () =>
      (await caches.open(version)).match(e.request),
    ),
  );
});
