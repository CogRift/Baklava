const CACHE_NAME = "baklava-static-v2";
const APP_BASE_URL = new URL(self.registration.scope);
const APP_BASE_PATH = APP_BASE_URL.pathname;
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./prototype/runtime/host-entry-loader.js?v=0.2.0",
  "./prototype/runtime/module-loader.js?v=0.1.0",
  "./prototype/runtime/host-entry.js?v=0.1.0",
  "./prototype/runtime/boot-screen.js",
  "./prototype/runtime/runtime-notice.js",
  "./prototype/runtime/desktop.js?v=0.9.97",
  "./prototype/web/styles.css?v=0.8.16",
  "./prototype/web/favicon.svg",
  "./prototype/modules/editor-field.css?v=0.1.2",
  "./prototype/vendor/nacl-fast.min.js?v=1",
  "./prototype/web/fragments/first-boot.html",
  "./prototype/web/fragments/desktop-shell.html",
  "./prototype/web/fragments/window-templates.html",
  "./prototype/web/fragments/system-overlays.html",
  "./prototype/web/fragments/runtime-notice.html"
];
const CACHEABLE_PREFIXES = [
  "prototype/",
  "runtime/",
  "modules/",
  "web/",
  "priv-app/",
  "test-apps/",
  "packages/",
  "vendor/"
];
const MAX_CACHE_ENTRY_BYTES = 16 * 1024 * 1024;

function cacheKeyFor(url) {
  const key = new URL(url.href);
  // Only the explicit asset version is a cache-busting parameter. Preserve
  // every other query parameter because it may select distinct module data.
  key.searchParams.delete("v");
  key.hash = "";
  return key.href;
}

function isCacheableRequest(request, url) {
  if (request.method !== "GET" || url.origin !== self.location.origin) return false;
  const path = url.pathname;
  if (!path.startsWith(APP_BASE_PATH)) return false;
  const relativePath = path.slice(APP_BASE_PATH.length);
  if (relativePath === "" || relativePath === "index.html" || relativePath === "web/index.html") return true;
  if (!CACHEABLE_PREFIXES.some(prefix => relativePath.startsWith(prefix))) return false;
  // Signed BAP archives are handled by the package installer/cache and must
  // not be duplicated in the browser's static-module cache.
  if (/\.(?:bap|zip)$/i.test(path)) return false;
  if (/\/packages\/(?:releases|system)\//.test(path)) return false;
  return true;
}

async function readCached(cache, key) {
  if (!cache) return null;
  try {
    return await cache.match(key);
  } catch {
    return null;
  }
}

async function networkFirst(request) {
  const url = new URL(request.url);
  const key = cacheKeyFor(url);
  let cache = null;
  try {
    cache = await caches.open(CACHE_NAME);
  } catch {
    // Cache Storage can be disabled or quota-restricted; live network access
    // must continue to work even when the offline layer is unavailable.
  }

  let response;
  try {
    response = await fetch(request, { cache: "no-cache" });
  } catch {
    const cached = await readCached(cache, key);
    if (cached) return cached;
    return new Response(
      "Baklava resource is unavailable: it has not been downloaded and no cached copy exists.",
      { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } }
    );
  }

  if (response.status >= 500) {
    const stale = await readCached(cache, key);
    if (stale) return stale;
  }

  if (response.ok && response.type !== "opaque" && response.status !== 206 && cache) {
    const length = Number(response.headers.get("content-length") || 0);
    if (!length || length <= MAX_CACHE_ENTRY_BYTES) {
      // A cache write failure must never replace a fresh network response with
      // an older cached version or turn a successful download into a failure.
      try {
        await cache.put(key, response.clone());
      } catch {
        // Keep the successful response; offline caching is best-effort.
      }
    }
  }

  // A real 4xx (especially 404) is never hidden by an older cached file.
  return response;
}

async function precacheShell(cache) {
  await Promise.all(SHELL_ASSETS.map(async asset => {
    const url = new URL(asset, APP_BASE_URL);
    const response = await fetch(new Request(url.href, { cache: "no-cache" }));
    if (!response.ok || response.type === "opaque") {
      throw new Error(`Baklava shell precache failed: ${url.pathname} (${response.status})`);
    }
    // Store under the same query-free key used by runtime fetch lookups.
    // This lets ?v=... URLs share one last-known-good offline copy.
    await cache.put(cacheKeyFor(url), response);
  }));
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await precacheShell(cache);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("baklava-static-") && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (!isCacheableRequest(request, url)) return;
  event.respondWith(networkFirst(request));
});
