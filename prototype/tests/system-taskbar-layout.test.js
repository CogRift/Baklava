import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const styles = await readFile(
  new URL("../priv-app/com.system.design/design.css", import.meta.url),
  "utf8"
);

test("system taskbar keeps window buttons separated and scrollable without shrinking", () => {
  const taskbar = styles.match(/#taskbar-windows\s*\{([^}]*)\}/)?.[1];
  const button = styles.match(/\.taskbar-window-item\s*\{([^}]*)\}/)?.[1];

  assert.ok(taskbar, "system taskbar window list styles must exist");
  assert.match(taskbar, /display:\s*flex/);
  assert.match(taskbar, /gap:\s*8px/);
  assert.match(taskbar, /overflow-x:\s*auto/);

  assert.ok(button, "taskbar window button styles must exist");
  assert.match(button, /flex:\s*0\s+0\s+auto/);
  assert.match(button, /white-space:\s*nowrap/);
});

test("Design Service manifest stays aligned with the signed system package version", async () => {
  const manifest = JSON.parse(await readFile(
    new URL("../priv-app/com.system.design/manifest.json", import.meta.url),
    "utf8"
  ));
  const packageCatalog = await readFile(
    new URL("../modules/system-package-manifests.js", import.meta.url),
    "utf8"
  );
  const version = packageCatalog.match(/id:\s*"com\.system\.design"[^\n]*version:\s*"([^"]+)"/)?.[1];

  assert.ok(version, "system package catalog must declare the Design Service version");
  assert.equal(manifest.version, version);
});
