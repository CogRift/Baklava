import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../../service-worker.js", import.meta.url), "utf8");

function createWorker(networkFetch, settings = {}) {
  const listeners = new Map();
  const records = new Map();
  const cache = {
    async match(key) {
      const url = key instanceof Request ? key.url : new URL(key, "https://baklava.test").href;
      return records.get(url)?.clone();
    },
    async put(key, response) {
      if (settings.failCachePut) throw new Error("quota exceeded");
      const url = key instanceof Request ? key.url : new URL(key, "https://baklava.test").href;
      records.set(url, response.clone());
    }
  };
  const self = {
    location: { origin: "https://baklava.test" },
    registration: { scope: settings.scope || "https://baklava.test/" },
    addEventListener: (name, callback) => listeners.set(name, callback),
    skipWaiting: async () => {},
    clients: { claim: async () => {} }
  };
  vm.runInNewContext(source, {
    self,
    caches: {
      open: async () => cache,
      keys: async () => ["baklava-static-v0", "baklava-static-v1"],
      delete: async key => key !== "baklava-static-v1"
    },
    URL,
    Request,
    Response,
    fetch: (...args) => {
      const request = args[0];
      const url = new URL(request.url);
      if (url.pathname.endsWith("/prototype/runtime/offline-assets.json")) {
        const assets = settings.offlineAssets || [
          "./prototype/modules/kernel-mock.js?v=0.9.51",
          "./prototype/modules/dom/host-compositor.js"
        ];
        return Promise.resolve(new Response(JSON.stringify({
          schema: "baklava-offline-assets-v1",
          version: 1,
          buildId: "test-build",
          assets
        }), { status: 200, headers: { "Content-Type": "application/json" } }));
      }
      return networkFetch(...args);
    }
  });
  return {
    records,
    async request(url, options = {}) {
      const request = new Request(new URL(url, "https://baklava.test"), options);
      let responsePromise;
      listeners.get("fetch")({
        request,
        respondWith(value) { responsePromise = value; }
      });
      return responsePromise ? responsePromise : null;
    },
    async install() {
      let pending;
      listeners.get("install")({ waitUntil(value) { pending = value; } });
      await pending;
    }
  };
}

test("cache-first loader reuses the same runtime module across Worker contexts and version queries", async () => {
  let online = true;
  let requests = 0;
  const worker = createWorker(async () => {
    requests += 1;
    if (!online) throw new TypeError("network disconnected");
    return new Response(`module-${requests}`, {
      status: 200,
      headers: { "Content-Type": "application/javascript", "Content-Length": "9" }
    });
  });

  const fresh = await worker.request("/prototype/modules/custom/example.js?v=1");
  assert.equal(await fresh.text(), "module-1");
  assert.equal(requests, 1);
  assert.ok(worker.records.has("https://baklava.test/prototype/modules/custom/example.js"));

  online = false;
  for (let index = 2; index <= 14; index += 1) {
    const cached = await worker.request("/prototype/modules/custom/example.js?v=" + index);
    assert.equal(await cached.text(), "module-1");
    assert.equal(cached.status, 200);
  }
  assert.equal(requests, 1, "Worker startup must not revalidate an already precached module");
});

test("a real 404 is not masked by a stale cached module", async () => {
  let missing = false;
  const worker = createWorker(async () => missing
    ? new Response("Not found", { status: 404 })
    : new Response("cached version", { status: 200 }));

  const cached = await worker.request("/prototype/web/fragments/example.html");
  assert.equal(await cached.text(), "cached version");

  missing = true;
  const notFound = await worker.request("/prototype/web/fragments/example.html", { cache: "reload" });
  assert.equal(notFound.status, 404);
  assert.equal(await notFound.text(), "Not found");
});

test("a cache write failure does not replace a fresh response with stale content", async () => {
  let version = "old";
  const settings = { failCachePut: false };
  const worker = createWorker(async () => new Response(version, { status: 200 }), settings);
  const oldResponse = await worker.request("/prototype/modules/cache-write.js");
  assert.equal(await oldResponse.text(), "old");

  version = "fresh";
  settings.failCachePut = true;
  const freshResponse = await worker.request("/prototype/modules/cache-write.js", { cache: "reload" });
  assert.equal(await freshResponse.text(), "fresh");
});

test("non-static and non-GET requests bypass the static cache", async () => {
  let requests = 0;
  const worker = createWorker(async () => {
    requests += 1;
    return new Response("ok");
  });
  assert.equal(await worker.request("/api/runtime/state"), null);
  assert.equal(await worker.request("/prototype/modules/no-post.js", { method: "POST" }), null);
  assert.equal(await worker.request("/prototype/packages/releases/app.bap"), null);
  assert.equal(requests, 0);
});


test("package catalogues remain network-first while runtime scripts stay cache-first", async () => {
  let version = 0;
  let requests = 0;
  const worker = createWorker(async request => {
    requests += 1;
    version += 1;
    return new Response(JSON.stringify({ version, url: request.url }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });

  for (const catalogue of ["repository", "system"]) {
    const first = await worker.request("/prototype/packages/" + catalogue + "/index.json");
    const firstVersion = JSON.parse(await first.text()).version;
    const second = await worker.request("/prototype/packages/" + catalogue + "/index.json");
    const secondVersion = JSON.parse(await second.text()).version;
    assert.equal(secondVersion, firstVersion + 1,
      catalogue + " catalogue must not be pinned to a stale Cache Storage response");
  }
  assert.equal(requests, 4, "both package catalogues must see the latest published version");
  assert.equal(await worker.request("/prototype/packages/system/com.system.settings.bap"), null,
    "signed BAP archives must remain outside Cache Storage");
});
test("only the version query is normalized; functional query parameters remain distinct", async () => {
  const worker = createWorker(async request => new Response(new URL(request.url).search, { status: 200 }));

  const russian = await worker.request("/prototype/data/locales.json?locale=ru");
  const english = await worker.request("/prototype/data/locales.json?locale=en");
  assert.equal(await russian.text(), "?locale=ru");
  assert.equal(await english.text(), "?locale=en");
  assert.ok(worker.records.has("https://baklava.test/prototype/data/locales.json?locale=ru"));
  assert.ok(worker.records.has("https://baklava.test/prototype/data/locales.json?locale=en"));
});

test("project-site worker resolves shell assets and cache scope below the repository path", async () => {
  const scope = "https://baklava.test/Baklava/";
  const fetched = [];
  const worker = createWorker(async request => {
    fetched.push(request.url);
    return new Response("ok", { status: 200 });
  }, { scope });

  await worker.install();

  assert.ok(worker.records.has("https://baklava.test/Baklava/index.html"));
  assert.ok(worker.records.has("https://baklava.test/Baklava/prototype/runtime/host-entry-loader.js"));
  assert.ok(fetched.every(url => new URL(url).pathname.startsWith("/Baklava/")));

  const inside = await worker.request("https://baklava.test/Baklava/prototype/modules/custom/example.js");
  assert.equal(inside.status, 200);
  assert.ok(worker.records.has("https://baklava.test/Baklava/prototype/modules/custom/example.js"));
  assert.equal(await worker.request("https://baklava.test/prototype/modules/outside.js"), null);
});

test("versioned shell assets are pre-cached under query-free keys on first install", async () => {
  const fetched = [];
  const worker = createWorker(async request => {
    fetched.push(request.url);
    return new Response("pre-cached", { status: 200 });
  });

  await worker.install();

  for (const path of [
    "/",
    "/index.html",
    "/prototype/runtime/host-entry-loader.js",
    "/prototype/runtime/module-loader.js",
    "/prototype/runtime/host-entry.js",
    "/prototype/runtime/boot-screen.js",
    "/prototype/runtime/runtime-notice.js",
    "/prototype/runtime/desktop.js",
    "/prototype/runtime/offline-assets.json",
    "/prototype/web/favicon.svg",
    "/prototype/vendor/nacl-fast.min.js",
    "/prototype/web/fragments/first-boot.html",
    "/prototype/web/fragments/desktop-shell.html",
    "/prototype/web/fragments/window-templates.html",
    "/prototype/web/fragments/system-overlays.html",
    "/prototype/web/fragments/runtime-notice.html"
  ]) {
    assert.ok(worker.records.has(`https://baklava.test${path}`), `missing precached shell asset: ${path}`);
  }
  assert.ok(fetched.some(url => url.includes("host-entry-loader.js?v=0.2.0")));
  assert.ok(worker.records.has("https://baklava.test/prototype/runtime/host-entry-loader.js"));
  assert.ok(worker.records.has("https://baklava.test/prototype/runtime/offline-assets.json"));
  assert.ok(worker.records.has("https://baklava.test/prototype/modules/kernel-mock.js"));
  assert.ok(worker.records.has("https://baklava.test/prototype/modules/dom/host-compositor.js"));
  assert.ok(!fetched.some(url => url.includes("/styles.css") || url.includes("/editor-field.css")),
    "system CSS is distributed inside the signed Design BAP, not the static shell cache");
});

test("manifest-listed runtime scripts are available offline even when they were never requested before", async () => {
  let online = true;
  const fetched = [];
  const scope = "https://baklava.test/Baklava/";
  const worker = createWorker(async request => {
    fetched.push(request.url);
    if (!online) throw new TypeError("network disconnected");
    const path = new URL(request.url).pathname;
    return new Response("source:" + path, {
      status: 200,
      headers: { "Content-Type": "application/javascript", "Content-Length": String(7 + path.length) }
    });
  }, {
    scope,
    offlineAssets: [
      "./prototype/modules/kernel-mock.js?v=0.9.51",
      "./prototype/modules/dom/host-compositor.js?v=0.1.0"
    ]
  });

  await worker.install();
  assert.ok(worker.records.has("https://baklava.test/Baklava/prototype/modules/kernel-mock.js"));
  assert.ok(worker.records.has("https://baklava.test/Baklava/prototype/modules/dom/host-compositor.js"));
  assert.ok(fetched.some(url => url.endsWith("/prototype/modules/kernel-mock.js?v=0.9.51")));

  online = false;
  const response = await worker.request(
    "https://baklava.test/Baklava/prototype/modules/kernel-mock.js?v=0.9.99"
  );
  assert.equal(response.status, 200);
  assert.match(await response.text(), /source:.*kernel-mock\.js$/);
});

test("offline manifest rejects paths outside the prototype scope", async () => {
  const worker = createWorker(async () => new Response("ok", { status: 200 }), {
    offlineAssets: ["../secrets.txt"]
  });
  await assert.rejects(worker.install(), /outside the prototype scope/);
});
