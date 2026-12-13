import test from "node:test";
import assert from "node:assert/strict";
import { provisionPreinstalledApps } from "../modules/preinstalled-apps.js";
import { SYSTEM_IMAGE_PACKAGES } from "../modules/system-image-packages.js?v=1.2.4";

function makeFile(blob, name) {
  return { name, arrayBuffer: () => blob.arrayBuffer() };
}

function fixture() {
  const records = new Map();
  const calls = [];
  const appRegistry = {
    get: id => records.get(id) ?? null,
    list: () => [...records.values()]
  };
  const installer = {
    async preview(file) {
      calls.push(["preview", file.name]);
      const id = file.name.replace(/\.bap$/, "");
      return { id, version: "1.2.3", signaturePresent: true, signature: "signed-envelope" };
    },
    async install(file, confirmed) {
      calls.push(["install", file.name, confirmed]);
      const id = file.name.replace(/\.bap$/, "");
      const record = { id, name: id, version: "1.2.3" };
      records.set(id, record);
      return record;
    },
    async update(file, confirmed) {
      calls.push(["update", file.name, confirmed]);
      const id = file.name.replace(/\.bap$/, "");
      const record = { id, name: id, version: "1.2.3" };
      records.set(id, record);
      return record;
    }
  };
  return { records, calls, appRegistry, installer };
}

const descriptor = (id = "com.baklava.redteam-lab", version = "1.2.3", dependsOn = []) => ({
  id, version, dependsOn, filename: `${id}.bap`, url: `/packages/system/${id}.bap`
});

const fetchPackage = async () => ({ ok: true, blob: async () => new Blob(["signed package"]) });

test("the user-installable Permission Center is not part of the preinstalled system image", () => {
  assert.equal(
    SYSTEM_IMAGE_PACKAGES.some(item => item.id === "com.baklava.permission-center"),
    false
  );
});

test("first boot installs through System Installer after validating signed package identity", async () => {
  const state = fixture();
  const results = await provisionPreinstalledApps({
    packages: [descriptor()], ...state,
    fetcher: fetchPackage,
    fileFactory: makeFile
  });
  assert.equal(state.calls.filter(([kind]) => kind === "install").length, 1);
  assert.deepEqual(state.calls.find(([kind]) => kind === "install"), ["install", descriptor().filename, true]);
  assert.equal(results[0].version, "1.2.3");
});

test("boot provisioning updates an older installed package through System Installer", async () => {
  const state = fixture();
  state.records.set(descriptor().id, { id: descriptor().id, version: "1.0.4" });
  await provisionPreinstalledApps({ packages: [descriptor()], ...state, fetcher: fetchPackage, fileFactory: makeFile });
  assert.equal(state.calls.some(([kind]) => kind === "update"), true);
});

test("boot provisioning never downgrades a newer installed package", async () => {
  const state = fixture();
  state.records.set(descriptor().id, { id: descriptor().id, version: "1.3.0" });
  let downloads = 0;
  const result = await provisionPreinstalledApps({
    packages: [descriptor()], ...state,
    fetcher: async () => { downloads++; return fetchPackage(); },
    fileFactory: makeFile
  });
  assert.equal(downloads, 0);
  assert.equal(state.calls.length, 0);
  assert.equal(result[0].version, "1.3.0");
});

test("boot provisioning rejects a mismatched package ID without stopping later packages", async () => {
  const state = fixture();
  let index = 0;
  const installer = {
    ...state.installer,
    async preview(file) {
      index++;
      return index === 1
        ? { id: "com.attacker.package", version: "1.0.5", signaturePresent: true, signature: "bad" }
        : { id: descriptor("com.baklava.demo-tool").id, version: "1.2.3", signaturePresent: true, signature: "good" };
    }
  };
  const results = await provisionPreinstalledApps({
    packages: [descriptor(), descriptor("com.baklava.demo-tool")],
    appRegistry: state.appRegistry, installer, fetcher: fetchPackage, fileFactory: makeFile
  });
  assert.equal(results[0].failed, true);
  assert.equal(results[0].error.code, "E_INTEGRITY");
  assert.equal(results[1].id, "com.baklava.demo-tool");
  assert.ok(state.records.has("com.baklava.demo-tool"));
});

test("a Kernel uninstall tombstone suppresses only that package on later boots", async () => {
  const state = fixture();
  let downloads = 0;
  const result = await provisionPreinstalledApps({
    packages: [descriptor()],
    ...state,
    isSuppressed: async id => id === "com.baklava.redteam-lab",
    fetcher: async () => { downloads++; return fetchPackage(); },
    fileFactory: makeFile
  });
  assert.equal(downloads, 0);
  assert.deepEqual(result[0], { id: "com.baklava.redteam-lab", suppressed: true, skipped: true });
});

test("a failed package fetch is reported and does not abort the base-image provisioning pass", async () => {
  const state = fixture();
  const errors = [];
  const results = await provisionPreinstalledApps({
    packages: [descriptor()],
    ...state,
    fetcher: async () => ({ ok: false, status: 503 }),
    fileFactory: makeFile,
    onPackageError: ({ item, error }) => errors.push([item.id, error.code])
  });
  assert.equal(results[0].failed, true);
  assert.deepEqual(errors, [["com.baklava.redteam-lab", "EIO"]]);
});


test("independent packages download and install concurrently", async () => {
  const state = fixture();
  const packages = [descriptor("com.baklava.concurrent-a"), descriptor("com.baklava.concurrent-b")];
  let started = 0;
  let release;
  const bothStarted = new Promise(resolve => { release = resolve; });
  const fetcher = async () => {
    started++;
    if (started === packages.length) release();
    await bothStarted;
    return fetchPackage();
  };

  const pending = provisionPreinstalledApps({
    packages, ...state, fetcher, fileFactory: makeFile
  });
  await bothStarted;
  assert.equal(started, 2, "both independent downloads must start before either resolves");
  const results = await pending;
  assert.equal(results.filter(item => !item.failed).length, 2);
  assert.equal(state.calls.filter(([kind]) => kind === "install").length, 2);
});

test("a dependent package starts only after its prerequisite is installed", async () => {
  const state = fixture();
  const prerequisite = "com.baklava.prerequisite";
  const consumer = "com.baklava.consumer";
  const fetched = [];
  const results = await provisionPreinstalledApps({
    packages: [descriptor(consumer, "1.2.3", [prerequisite]), descriptor(prerequisite)],
    ...state,
    fetcher: async url => {
      const id = url.split("/").pop().replace(/\.bap$/, "");
      fetched.push(id);
      if (id === consumer) assert.ok(state.records.has(prerequisite));
      return fetchPackage();
    },
    fileFactory: makeFile
  });
  assert.equal(results.every(item => !item.failed), true);
  assert.deepEqual(fetched, [prerequisite, consumer]);
});

test("missing dependencies and cycles are rejected before network or install side effects", async () => {
  const state = fixture();
  let downloads = 0;
  const fetcher = async () => { downloads++; return fetchPackage(); };

  await assert.rejects(
    provisionPreinstalledApps({
      packages: [descriptor("com.baklava.consumer", "1.2.3", ["com.baklava.missing"])],
      ...state, fetcher, fileFactory: makeFile
    }),
    error => error.code === "ENOENT"
  );
  await assert.rejects(
    provisionPreinstalledApps({
      packages: [
        descriptor("com.baklava.cycle-a", "1.2.3", ["com.baklava.cycle-b"]),
        descriptor("com.baklava.cycle-b", "1.2.3", ["com.baklava.cycle-a"])
      ],
      ...state, fetcher, fileFactory: makeFile
    }),
    error => error.code === "ELOOP"
  );
  assert.equal(downloads, 0);
  assert.equal(state.calls.length, 0);
});

test("a failed prerequisite blocks only its dependents", async () => {
  const state = fixture();
  const prerequisite = "com.baklava.broken";
  const consumer = "com.baklava.blocked";
  const downloaded = [];
  const results = await provisionPreinstalledApps({
    packages: [descriptor(consumer, "1.2.3", [prerequisite]), descriptor(prerequisite)],
    ...state,
    fetcher: async url => {
      const id = url.split("/").pop().replace(/\.bap$/, "");
      downloaded.push(id);
      return id === prerequisite ? { ok: false, status: 503 } : fetchPackage();
    },
    fileFactory: makeFile
  });
  const byId = new Map(results.map(item => [item.id, item]));
  assert.equal(byId.get(prerequisite).error.code, "EIO");
  assert.equal(byId.get(consumer).error.code, "EDEPENDENCY");
  assert.deepEqual(downloaded, [prerequisite]);
});

test("Red-Team system package metadata tracks the signed 1.2.4 archive", () => {
  const app = SYSTEM_IMAGE_PACKAGES.find(item => item.id === "com.baklava.redteam-lab");
  assert.ok(app);
  assert.equal(app.version, "1.2.4");
  assert.match(app.url, /com\.baklava\.redteam-lab\.bap\?v=1\.2\.4$/);
});
