/**
 * WellQC+ Workstation — Progressive Web App (PWA) Service Worker
 *
 * Cache Strategy:
 * - Cache Name: Bumped to wellqc-pwa-v4 to purge stale caches & activate fixed offline fallback.
 * - Cache ONLY static immutable assets (fonts, brand images, icons, _next/static) + /offline shell.
 * - NEVER cache Next.js React Server Component (RSC) payloads (/_rsc=, headers) or /api/* responses.
 * - Navigation requests use Network-First with reliable /offline + self-contained HTML fallback.
 */

const CACHE_NAME = "wellqc-pwa-v4";

const PRECACHE_ASSETS = [
  "/offline",
  "/manifest.webmanifest",
  "/fonts/SFPRODISPLAYREGULAR.woff",
  "/fonts/SFPRODISPLAYMEDIUM.woff",
  "/fonts/SFPRODISPLAYBOLD.woff",
  "/brand/wellqc-icon.svg",
  "/brand/icon-192.png",
  "/brand/icon-512.png",
  "/brand/wellqc-logo-full-light.png",
  "/brand/wellqc-logo-full-transparent.png",
];

const INLINE_OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>WellQC+ | Offline</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#090d16;color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;padding:16px}
    .card{max-width:420px;width:100%;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,.45)}
    h1{font-size:20px;margin:0 0 8px}
    p{font-size:13px;color:#94a3b8;line-height:1.5;margin:0 0 20px}
    button{width:100%;padding:12px 16px;border:0;border-radius:12px;background:#06b6d4;color:#020617;font-weight:700;font-size:13px;cursor:pointer}
  </style>
</head>
<body>
  <div class="card">
    <h1>Workstation Offline</h1>
    <p>You are currently disconnected from the network. For NUPRC data confidentiality, proprietary well logs are not stored offline. This page will automatically reconnect when internet returns.</p>
    <button onclick="window.location.reload()">Check Connection</button>
  </div>
  <script>window.addEventListener("online",function(){window.location.reload();});</script>
</body>
</html>`;

// Install: Cache offline fallback and core static assets independently (one failure won't abort others)
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_ASSETS.map((asset) =>
            cache.add(asset).catch((err) => {
              console.warn("[WellQC SW] Skipped precache asset:", asset, err);
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

// Activate: Clean up all legacy cache versions & claim active clients immediately
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME)
            .map((name) => {
              console.log("[WellQC SW] Purging obsolete cache:", name);
              return caches.delete(name);
            })
        )
      )
      .then(() => self.clients.claim())
  );
});

// Fetch: Strategy router
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 1. Bypass non-GET and cross-origin requests
  if (request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  // 2. Bypass localhost & local development entirely
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
    return;
  }

  // 3. Bypass API endpoints — live subsurface telemetry & health probes must never be cached
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  // 4. CRITICAL: Bypass Next.js React Server Component (RSC) payloads & server actions
  const isRscRequest =
    url.searchParams.has("_rsc") ||
    url.search.includes("_rsc=") ||
    request.headers.get("RSC") === "1" ||
    request.headers.has("Next-Router-State-Tree") ||
    request.headers.has("Next-Router-Prefetch") ||
    request.headers.has("Next-Url") ||
    request.headers.has("Next-Action");

  if (isRscRequest) {
    return;
  }

  // 5. Bypass internal Next.js server chunks & build manifests that are not static assets
  if (url.pathname.startsWith("/_next/") && !url.pathname.startsWith("/_next/static/")) {
    return;
  }

  // 6. Navigation requests (HTML pages): Network-first with reliable offline fallback
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const offlinePage = await caches.match("/offline", { ignoreSearch: true });
        if (offlinePage) return offlinePage;
        return new Response(INLINE_OFFLINE_HTML, {
          status: 503,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      })
    );
    return;
  }

  // 7. Static Assets (fonts, brand images, icons, _next/static immutable files): Cache-first
  const isStatic =
    url.pathname.startsWith("/fonts/") ||
    url.pathname.startsWith("/brand/") ||
    url.pathname.startsWith("/_next/static/") ||
    url.pathname === "/manifest.webmanifest" ||
    /\.(?:png|jpg|jpeg|svg|webp|woff|woff2|ico|css|js)$/i.test(url.pathname);

  if (isStatic) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            if (response && response.status === 200) {
              const clone = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            }
            return response;
          })
          .catch(() => new Response("", { status: 504, statusText: "Offline" }));
      })
    );
    return;
  }
});

// Message listener (for skipWaiting updates)
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});
