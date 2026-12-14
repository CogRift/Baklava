import test from "node:test";
import assert from "node:assert/strict";
import { clearBrowserOriginData, navigateToFreshBoot } from "../modules/origin-data-reset.js";

function harness() {
  const state = {
    local: 0, session: 0, db: [], caches: new Set(["static-v2", "old-cache"]),
    registrations: 2, files: new Map([["profile", "dir"], ["draft", "file"]]),
    cookies: new Map([["session", "x"], ["theme", "dark"]])
  };
  const document = {};
  Object.defineProperty(document, "cookie", {
    get: () => [...state.cookies].map(([k, v]) => k + "=" + v).join("; "),
    set(value) {
      const name = String(value).split(";", 1)[0].split("=", 1)[0].trim();
      if (/max-age\s*=\s*0/i.test(String(value))) state.cookies.delete(name);
    }
  });
  const indexedDB = {
    async databases() { return [{ name: "kernel" }, { name: "user-data" }]; },
    deleteDatabase(name) {
      state.db.push(name);
      const request = {};
      queueMicrotask(() => request.onsuccess?.());
      return request;
    }
  };
  const root = {
    async *entries() { for (const row of state.files) yield row; },
    async removeEntry(name) { state.files.delete(name); }
  };
  return {
    state,
    globalRef: {
      localStorage: { clear() { state.local++; } },
      sessionStorage: { clear() { state.session++; } },
      document,
      location: { pathname: "/Baklava/", hostname: "example.test" },
      indexedDB,
      caches: {
        async keys() { return [...state.caches]; },
        async delete(name) { return state.caches.delete(name); }
      },
      navigator: {
        serviceWorker: {
          async getRegistrations() {
            return Array.from({ length: state.registrations }, () => ({
              async unregister() { state.registrations--; return true; }
            }));
          }
        },
        storage: { async getDirectory() { return root; } }
      }
    }
  };
}

test("Reset clears browser origin storage, databases, caches, workers, OPFS and accessible cookies", async () => {
  const { globalRef, state } = harness();
  const result = await clearBrowserOriginData({ globalRef });
  assert.equal(state.local, 1);
  assert.equal(state.session, 1);
  assert.equal(state.cookies.size, 0);
  assert.deepEqual(state.db.sort(), ["kernel", "user-data"]);
  assert.equal(state.caches.size, 0);
  assert.equal(state.registrations, 0);
  assert.equal(state.files.size, 0);
  assert.deepEqual(result, {
    localStorage: true, sessionStorage: true, cookies: 2, serviceWorkers: 2,
    caches: 2, indexedDatabases: 2, opfsEntries: 2
  });
});

test("Reset fails closed if IndexedDB deletion is blocked by another tab", async () => {
  const { globalRef } = harness();
  globalRef.indexedDB.deleteDatabase = () => {
    const request = {};
    queueMicrotask(() => request.onblocked?.());
    return request;
  };
  await assert.rejects(clearBrowserOriginData({ globalRef }),
    error => error.code === "EBUSY" && /other Baklava tabs/i.test(error.message));
});

test("Reset immediately navigates to a clean cache-busted site URL", () => {
  let destination = "";
  const globalRef = {
    URL,
    location: {
      href: "https://example.test/Baklava/?old=1#desktop",
      replace(url) { destination = url; }
    }
  };
  assert.equal(navigateToFreshBoot(globalRef), true);
  const target = new URL(destination);
  assert.equal(target.pathname, "/Baklava/");
  assert.equal(target.searchParams.has("old"), false);
  assert.ok(target.searchParams.get("__baklava_reset"));
  assert.equal(target.hash, "");
});
