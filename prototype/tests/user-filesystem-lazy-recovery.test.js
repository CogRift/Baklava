import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

test("Kernel boot defers app-data recovery instead of scanning every user's filesystem", async () => {
  const backing = new MemoryDurableStateStore();
  const prefixes = [];
  const durableStore = new Proxy(backing, {
    get(target, key) {
      if (key === "list") {
        return async prefix => {
          prefixes.push(prefix);
          return target.list(prefix);
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });

  const env = createPrototypeEnvironment({
    documentRef: null,
    durableStateStore: durableStore,
    privilegedAppManifests: []
  });
  await env.ready;

  assert.equal(prefixes.includes("fs/users/"), false,
    "boot must not enumerate or copy every app-data file before desktop startup");
  assert.equal(prefixes.some(prefix =>
    typeof prefix === "string" && prefix.startsWith("fs/users/")
  ), false, "no owner filesystem is read until an app accesses it");
});
