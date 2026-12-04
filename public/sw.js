const CACHE = "voicefind-shell-v21";
const CORE = ["/", "/manifest.webmanifest", "/favicon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    await Promise.all(CORE.map(async (path) => {
      const response = await fetch(path, { redirect: "error", credentials: "same-origin" });
      if (response.ok && !/private|no-store/i.test(response.headers.get("cache-control") || "")) {
        await cache.put(path, response);
      }
    }));
  }).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("voicefind-shell-") && key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.search ||
      ["authorization", "x-voicefind-share-token", "x-voicefind-cloud-key", "rsc"].some((name) => request.headers.has(name))) return;
  const navigation = request.mode === "navigate";
  const immutableAsset = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?)$/.test(url.pathname);
  const buildAsset = /^\/_next\/static\/(chunks|css)\/[A-Za-z0-9_-]{8,}\.(js|css)$/.test(url.pathname);
  if (!CORE.includes(url.pathname) && !immutableAsset && !buildAsset) return;
  const fromNetwork = () => fetch(request).then((response) => {
    if (response.ok && !response.redirected && !/no-store|private/i.test(response.headers.get("cache-control") || "")) {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then(async (cache) => {
        await cache.put(request, copy);
        const keys = await cache.keys();
        if (keys.length > 200) await Promise.all(keys.filter((key) => !CORE.includes(new URL(key.url).pathname)).slice(0, keys.length - 200).map((key) => cache.delete(key)));
      }).catch(() => undefined));
    }
    return response;
  }).catch(async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    if (navigation) return (await caches.match("/")) || new Response("Offline", { status: 503 });
    // Never return HTML as a missing JavaScript chunk or an API response.
    return new Response("Offline", { status: 503 });
  });
  event.respondWith(immutableAsset || buildAsset
    ? caches.open(CACHE).then(async (cache) => (await cache.match(request)) || fromNetwork())
    : fromNetwork());
});
