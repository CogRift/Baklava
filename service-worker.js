const CACHE_NAME = "baklava-static-7f942029b02f7572";
const APP_BASE_URL = new URL(self.registration.scope);
const APP_BASE_PATH = APP_BASE_URL.pathname;
const OFFLINE_MANIFEST = "./prototype/runtime/offline-assets.json?v=1";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./prototype/runtime/host-entry-loader.js?v=0.2.0",
  "./prototype/runtime/module-loader.js?v=0.1.2",
  "./prototype/runtime/host-entry.js?v=0.1.0",
  "./prototype/runtime/boot-screen.js",
  "./prototype/runtime/runtime-notice.js",
  "./prototype/runtime/desktop.js?v=0.9.97",
  "./prototype/runtime/offline-assets.json?v=1",
  "./prototype/web/favicon.svg",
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
const MAX_OFFLINE_ASSETS = 4096;
const PRECACHE_BATCH_SIZE = 12;

function cacheKeyFor(url) {
  const key = new URL(url.href);
  // Only the explicit asset version is cache-busting. Preserve functional
  // query parameters because they may select distinct module or data content.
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
  // Signed BAP archives are cached by the verified package store, not duplicated
  // in Cache Storage as unverified static responses.
  if (/\.(?:bap|zip)$/i.test(path)) return false;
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

async function cacheFirst(request) {
  const url = new URL(request.url);
  const key = cacheKeyFor(url);
  let cache = null;
  try {
    cache = await caches.open(CACHE_NAME);
  } catch {
    // Cache Storage can be disabled or quota-restricted; live network access
    // must continue to work even when the offline layer is unavailable.
  }

  // Runtime modules are immutable for one generated offline build. Every
  // Worker context must receive the same already-verified static response;
  // never revalidate the same JS/WASM file against GitHub on each Worker boot.
  const explicitReload = request.cache === "reload" || request.cache === "no-store";
  if (!explicitReload) {
    const cached = await readCached(cache, key);
    if (cached) return cached;
  }

  let response;
  try {
    response = await fetch(request);
  } catch {
    const cached = await readCached(cache, key);
    if (cached) return cached;
    return new Response(
      "Baklava resource is unavailable: it has not been downloaded and no cached copy exists.",
      { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } }
    );
  }

  if (response.ok && response.type !== "opaque" && response.status !== 206 && cache) {
    const length = Number(response.headers.get("content-length") || 0);
    if (!length || length <= MAX_CACHE_ENTRY_BYTES) {
      try {
        await cache.put(key, response.clone());
      } catch {
        // Keep the successful response; offline caching is best-effort.
      }
    }
  }
  return response;
}

async function networkFirst(request) {
  const url = new URL(request.url);
  const key = cacheKeyFor(url);
  let cache = null;
  try { cache = await caches.open(CACHE_NAME); } catch {}
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response.status >= 500) {
      const stale = await readCached(cache, key);
      if (stale) return stale;
    }
    if (response.ok && response.type !== "opaque" && response.status !== 206 && cache) {
      try { await cache.put(key, response.clone()); } catch {}
    }
    // Navigation 4xx is real and is not hidden by a stale shell.
    return response;
  } catch {
    const cached = await readCached(cache, key);
    if (cached) return cached;
    return new Response(
      "Baklava entry page is unavailable and has no cached copy.",
      { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } }
    );
  }
}

async function fetchPrecacheAsset(cache, asset) {
  if (typeof asset !== "string" || !asset.startsWith("./") ||
      asset.startsWith("../") || asset.includes("/../") || asset.startsWith("//")) {
    throw new Error("Baklava offline manifest contains an invalid asset path");
  }
  const url = new URL(asset, APP_BASE_URL);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(APP_BASE_PATH)) {
    throw new Error("Baklava offline asset escapes the application origin or scope");
  }
  const response = await fetch(new Request(url.href, { cache: "no-cache" }));
  if (!response.ok || response.type === "opaque" || response.status === 206) {
    throw new Error(`Baklava offline precache failed: ${url.pathname} (${response.status})`);
  }
  const length = Number(response.headers.get("content-length") || 0);
  if (length > MAX_CACHE_ENTRY_BYTES) {
    throw new Error(`Baklava offline asset exceeds the per-file cache limit: ${url.pathname}`);
  }
  await cache.put(cacheKeyFor(url), response);
}

async function precacheShell(cache) {
  await Promise.all(SHELL_ASSETS.map(asset => fetchPrecacheAsset(cache, asset)));

  const manifestUrl = new URL(OFFLINE_MANIFEST, APP_BASE_URL);
  const manifestResponse = await fetch(new Request(manifestUrl.href, { cache: "no-cache" }));
  if (!manifestResponse.ok || manifestResponse.type === "opaque") {
    throw new Error(`Baklava offline asset manifest is unavailable (${manifestResponse.status})`);
  }
  const manifest = await manifestResponse.json();
  if (manifest?.schema !== "baklava-offline-assets-v1" ||
      manifest.version !== 1 || !Array.isArray(manifest.assets) ||
      manifest.assets.length > MAX_OFFLINE_ASSETS) {
    throw new Error("Baklava offline asset manifest failed schema validation");
  }

  // Bound concurrent requests: a phone must not open hundreds of network
  // connections just to prepare the offline runtime cache.
  if (manifest.assets.some(asset => typeof asset !== "string" || !asset.startsWith("./prototype/") ||
      asset.startsWith("../") || asset.includes("/../"))) {
    throw new Error("Baklava offline manifest contains an asset outside the prototype scope");
  }
  for (let offset = 0; offset < manifest.assets.length; offset += PRECACHE_BATCH_SIZE) {
    const batch = manifest.assets.slice(offset, offset + PRECACHE_BATCH_SIZE);
    await Promise.all(batch.map(asset => fetchPrecacheAsset(cache, asset)));
  }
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
  const relativePath = url.pathname.slice(APP_BASE_PATH.length);
  const isEntryDocument = relativePath === "" || relativePath === "index.html" || relativePath === "web/index.html";
  const isPackageCatalogue = /^prototype\/packages\/(?:repository|system)\/[^/]+\.json$/i.test(relativePath);
  event.respondWith(isEntryDocument || isPackageCatalogue ? networkFirst(request) : cacheFirst(request));
});
