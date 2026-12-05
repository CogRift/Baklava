import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_PERMISSION_IDS, APP_PERMISSION_CATALOG } from "../modules/permissions-catalog.js";
import {
  APP_PERMISSIONS,
  SYSTEM_ONLY_PERMISSIONS,
  createPermissionScope
} from "../test-apps/com.baklava.permission-center/code/permissions.js";

const manifest = JSON.parse(readFileSync(
  new URL("../test-apps/com.baklava.permission-center/manifest.json", import.meta.url),
  "utf8"
));

test("Permission Center declares every ordinary-app permission exactly once", () => {
  assert.deepEqual([...manifest.requested].sort(), [...APP_PERMISSION_IDS].sort());
  assert.deepEqual(APP_PERMISSIONS.map(item => item.id).sort(), [...APP_PERMISSION_IDS].sort());
  assert.equal(new Set(manifest.requested).size, manifest.requested.length);
});

test("Permission Center lists all system-only permissions without requesting them", () => {
  const expected = APP_PERMISSION_CATALOG.filter(item => item.systemOnly === true).map(item => item.id);
  assert.deepEqual(SYSTEM_ONLY_PERMISSIONS.map(item => item.id), expected);
  assert.equal(SYSTEM_ONLY_PERMISSIONS.some(item => manifest.requested.includes(item.id)), false);
});

test("Permission Center builds exact scoped grants for audio and app storage", () => {
  assert.deepEqual(createPermissionScope("audio.out.speaker"), {
    path: "audio.out.speaker"
  });
  assert.deepEqual(createPermissionScope("files.user.read"), {
    path: "app-data", mode: "read"
  });
  assert.deepEqual(createPermissionScope("files.user.write"), {
    path: "app-data", mode: "write"
  });
});

test("network permission is bound to an exact HTTPS origin and selected methods", () => {
  assert.deepEqual(createPermissionScope("network.egress", {
    origin: "https://example.com",
    methods: "GET,POST"
  }), {
    origin: "https://example.com",
    methods: ["GET", "POST"]
  });
  for (const origin of [
    "http://example.com",
    "https://example.com/path",
    "https://example.com/",
    "https://user:pass@example.com"
  ]) {
    assert.throws(
      () => createPermissionScope("network.egress", { origin, methods: "GET" }),
      error => error.code === "EINVAL"
    );
  }
});

test("network permission rejects unsupported methods", () => {
  assert.throws(
    () => createPermissionScope("network.egress", {
      origin: "https://example.com",
      methods: "TRACE"
    }),
    error => error.code === "EINVAL"
  );
});
