import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes, webcrypto } from "node:crypto";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { createStoredZip, readBapArchive, normalizeBapPath, packageSignaturePayload } from "../modules/bap-archive.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { startAppManagerService } from "../priv-app/com.system.app-manager/service.js";

function named(blob, name = "test.bap") {
  Object.defineProperty(blob, "name", { value: name, configurable: true });
  return blob;
}

async function makeSignedArchive(env, paths = {}) {
  const entries = new Map([
    ["manifest.json", JSON.stringify({
      id: "sample.package",
      name: "Sample Package",
      version: "1.0.0",
      requested: ["audio.out.speaker"],
      provides: []
    })],
    ["code/main.js", "export const entry = true;"],
    ...Object.entries(paths)
  ]);
  const signature = await env.systemServices.signDemoPackage(entries);
  entries.set("signature.sig", signature);
  return named(createStoredZip(entries));
}

class BlobReadTrackingStore extends MemoryDurableStateStore {
  blobReads = [];
  async get(key) {
    if (typeof key === "string" && key.startsWith("packages-v2/blobs/")) this.blobReads.push(key);
    return super.get(key);
  }
}

function replaceBytes(buffer, fromText, toText) {
  const bytes = new Uint8Array(buffer);
  const from = new TextEncoder().encode(fromText);
  const to = new TextEncoder().encode(toText);
  assert.equal(from.length, to.length, "replacement must preserve ZIP filename byte length");
  let replaced = 0;
  for (let i = 0; i <= bytes.length - from.length; i++) {
    let matches = true;
    for (let j = 0; j < from.length; j++) if (bytes[i + j] !== from[j]) { matches = false; break; }
    if (matches) {
      bytes.set(to, i);
      replaced++;
      i += from.length - 1;
    }
  }
  assert.ok(replaced >= 2, "both local and central ZIP names must be replaced");
  return bytes;
}

test("BAP: installed locale catalogs are readable only for declared locales", async () => {
  const env = createPrototypeEnvironment();
  const manifest = {
    id: "localized.sample",
    name: "Localized Sample",
    version: "1.0.0",
    requested: [],
    locales: { default: "en", available: ["en", "ru"], path: "locales/{locale}.json" }
  };
  const catalogs = {
    en: { title: "Application" },
    ru: { title: "Приложение" }
  };
  const entries = new Map([
    ["manifest.json", JSON.stringify(manifest)],
    ["code/main.js", "export const entry = true;"],
    ["locales/en.json", JSON.stringify(catalogs.en)],
    ["locales/ru.json", JSON.stringify(catalogs.ru)]
  ]);
  const signature = await env.systemServices.signDemoPackage(entries);
  entries.set("signature.sig", signature);
  const installed = await env.core.installer.install(named(createStoredZip(entries)), true);

  assert.deepEqual(installed.locales, manifest.locales);
  assert.deepEqual(JSON.parse(await env.systemServices.readInstalledLocale(installed.id, "en")), catalogs.en);
  assert.deepEqual(JSON.parse(await env.systemServices.readInstalledLocale(installed.id, "ru")), catalogs.ru);
  await assert.rejects(env.systemServices.readInstalledLocale(installed.id, "fr"),
    error => error.code === "EACCES");
  await assert.rejects(env.systemServices.readInstalledLocale(installed.id, "../manifest"),
    error => error.code === "EINVAL");
});

test("BAP: trusted app-manager Router serves the active package locale", async () => {
  const env = createPrototypeEnvironment();
  const manifest = {
    id: "localized.route",
    name: "Localized Route",
    version: "1.0.0",
    requested: [],
    locales: { default: "ru", available: ["ru", "en"], path: "locales/{locale}.json" }
  };
  const entries = new Map([
    ["manifest.json", JSON.stringify(manifest)],
    ["code/main.js", "export const entry = true;"],
    ["locales/ru.json", JSON.stringify({ title: "Приложение" })],
    ["locales/en.json", JSON.stringify({ title: "Application" })]
  ]);
  entries.set("signature.sig", await env.systemServices.signDemoPackage(entries));
  await env.core.installer.install(named(createStoredZip(entries)), true);

  const managerArchive = await readFile(new URL("../system-packages/com.system.app-manager.bap", import.meta.url));
  await env.core.installer.installSystemPackage(new Blob([managerArchive]));
  const managerSession = env.systemServices.processStart({
    appId: "com.system.app-manager", uid: "system", sandboxMode: "strict"
  });
  env.systemServices.grantCritical(managerSession, "system.app-manager");
  const dispose = await startAppManagerService({
    core: env.core, session: managerSession, systemServices: env.systemServices
  });
  try {
    const serialized = await env.core.kernel.router.process(managerSession, "system.app-manager", {
      action: "read-locale", appId: manifest.id, locale: "en"
    });
    assert.deepEqual(JSON.parse(serialized), { title: "Application" });
    await assert.rejects(env.core.kernel.router.process(managerSession, "system.app-manager", {
      action: "read-locale", appId: manifest.id, locale: "fr"
    }), error => error.code === "EACCES");
  } finally { await dispose(); }
});

test("BAP: installer previews manifest in memory and requires explicit confirmation", async () => {
  const env = createPrototypeEnvironment();
  const file = await createDemoBap(env.systemServices);
  const before = env.kernel.audit.length;
  const preview = await env.core.installer.preview(file);
  assert.equal(preview.id, "demo.speaker");
  assert.equal(preview.trust, "unverified-preview");
  assert.deepEqual(preview.requested, ["audio.out.speaker", "files.user.read", "files.user.write"]);
  assert.equal(env.core.installer.list().length, 0);
  assert.equal(env.kernel.audit.length, before);

  await assert.rejects(env.core.installer.install(file, false), error => error.code === "EACCES");
  assert.equal(env.core.installer.list().length, 0);
});

test("BAP: enrolled publisher key is used for installation and revocation immediately denies new packages", async () => {
  const storage = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  const pair = generateKeyPairSync("ed25519");
  const publisher = "com.test.publisher";
  const keyId = "bap-release-2026";
  const publicKeySpki = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  await env.publisherTrust.enroll(env.systemSession, {
    publisher, keyId, publicKeySpki, usages: ["bap"]
  });

  async function signedPackage(id) {
    const entries = new Map([
      ["manifest.json", JSON.stringify({
        id, name: "Trusted Third Party", version: "1.0.0", requested: [], provides: []
      })],
      ["code/main.js", "export const entry = true;"]
    ]);
    const payload = await packageSignaturePayload(entries, webcrypto);
    const signature = signBytes(null, Buffer.from(payload), pair.privateKey).toString("hex");
    entries.set("signature.sig", JSON.stringify({
      algorithm: "Ed25519", publisher, key_id: keyId, signature
    }));
    return named(createStoredZip(entries), id + ".bap");
  }

  const installed = await env.core.installer.install(await signedPackage("trusted.sample"), true);
  assert.equal(installed.id, "trusted.sample");
  await env.publisherTrust.revoke(env.systemSession, publisher, keyId, "publisher key compromised");
  await assert.rejects(
    env.core.installer.install(await signedPackage("trusted.after-revoke"), true),
    error => error.code === "E_INTEGRITY"
  );
});

test("BAP: valid signed package is staged and atomically published by Kernel", async () => {
  const env = createPrototypeEnvironment();
  const file = await createDemoBap(env.systemServices);
  const preview = await env.core.installer.preview(file);
  const installed = await env.core.installer.install(file, true);
  assert.equal(installed.id, preview.id);
  assert.equal(installed.version, "1.0.0");
  assert.equal(env.core.installer.get?.(installed.id) ?? env.core.apps.get(installed.id).id, installed.id);
  const session = env.kernel.createSession({ appId: installed.id, uid: "local", sandboxMode: "standard" });
  const code = await env.systemServices.readInstalledEntry(installed.id, "code/main.js", "local", "user");
  assert.match(code, /Hello from a \.bap/);
  await assert.rejects(env.kernel.readFile(session, "/users/local/apps/demo.speaker/staging/main.js"), error => error.code === "ENOENT");
  assert.ok(env.kernel.audit.some(entry => entry.type === "app.install.commit"));
  assert.equal(env.core.installer.list().length, 1);
});



test("two Kernel runtimes cannot install the same signed app concurrently", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await Promise.all([first.ready, second.ready]);
  const file = await createDemoBap(first.systemServices, {
    id: "apps.concurrent", name: "Concurrent Install"
  });
  const results = await Promise.allSettled([
    first.core.installer.install(file, true),
    second.core.installer.install(file, true)
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const rejected = results.find(result => result.status === "rejected");
  assert.equal(rejected.reason.code, "EEXIST");
  const registry = await storage.get("packages-v2/users/local/apps/apps.concurrent/meta");
  assert.equal(registry.schema, "bap-installed-v2");
  assert.equal(registry.fileStorage, "sha256-blobs-v1");
  assert.equal(registry.fileDigests.length, registry.entryPaths.length);
  assert.ok((await storage.list("packages-v2/blobs/")).length > 0);
  await Promise.all([first.kernel.flushAuditJournal(), second.kernel.flushAuditJournal()]);
  const auditRows = await storage.list("security/audit/records/");
  assert.deepEqual(auditRows.map(row => row.value.sequence),
    Array.from({ length: auditRows.length }, (_, index) => index + 1),
    "independent Kernel runtimes append to one globally fenced audit sequence");
  const auditHead = await storage.get("security/audit/head");
  assert.equal(auditHead.sequence, auditRows.length);
  assert.equal(auditHead.seal, auditRows.at(-1).value.seal);
  assert.equal(first.core.installer.list().length, 1);
  assert.equal(second.core.installer.list().length, 1,
    "the second runtime refreshes its local registry from the single durable package");
});


test("stale Kernel runtime refreshes durable app state before move and uninstall", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, {
    id: "apps.stale", name: "Stale Runtime"
  }), true);

  const stale = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await stale.ready;
  await first.core.installer.move("apps.stale", "system", true);
  assert.equal((await storage.get("packages-v2/system/apps/apps.stale/meta")).distribution, "system",
    "distribution movement updates the target identity descriptor");
  assert.equal(stale.core.installer.listPackages("local").find(app => app.id === "apps.stale").distribution, "user",
    "list is a local snapshot until a management operation refreshes it");

  await stale.core.installer.move("apps.stale", "user", true, "local", "local", "system");
  assert.equal((await storage.get("packages-v2/users/local/apps/apps.stale/meta")).distribution, "user");
  await first.core.installer.uninstall("apps.stale", "local", "user");
  assert.equal((await storage.get("packages-v2/users/local/apps/apps.stale/meta")), null);
  assert.equal((await storage.list("packages-v2/users/local/apps/apps.stale/")).length, 0);
});

test("BAP registry persists signed package files, distribution moves and uninstall across Kernel reconstruction", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  const file = await createDemoBap(first.systemServices);
  const installed = await first.core.installer.install(file, true);
  assert.equal((await storage.get("packages-v2/users/local/apps/demo.speaker/meta"))?.fileStorage, "sha256-blobs-v1");
  assert.ok((await storage.list("packages-v2/blobs/")).length > 0);

  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await second.ready;
  assert.equal(second.core.apps.get("demo.speaker").version, installed.version);
  assert.match(await second.systemServices.readInstalledEntry("demo.speaker", "code/main.js"), /Hello from a \.bap/);
  await second.core.installer.move("demo.speaker", "system", true);

  const third = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await third.ready;
  assert.equal(third.core.apps.get("demo.speaker").distribution, "system");
  assert.match(await third.systemServices.readInstalledEntry("demo.speaker", "code/main.js"), /Hello from a \.bap/);
  await third.core.installer.uninstall("demo.speaker");

  const fourth = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await fourth.ready;
  assert.equal(fourth.core.apps.list().length, 0);
  assert.equal((await storage.list("packages-v2/system/apps/demo.speaker/")).length, 0);
});


test("BAP boot recovery restores signed package metadata without loading application files", async () => {
  const storage = new BlobReadTrackingStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, {
    id: "lazy.package", name: "Lazy Package"
  }), true);
  assert.ok((await storage.listKeys("packages-v2/blobs/")).length > 0);

  storage.blobReads.length = 0;
  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  assert.equal(recovered.core.apps.list().some(app => app.id === "lazy.package"), true);
  assert.deepEqual(storage.blobReads, [], "boot must not read any application package blob");

  const source = await recovered.systemServices.readInstalledModule("lazy.package", "code/main.js");
  assert.match(source, /Hello from a \.bap application/);
  assert.equal(storage.blobReads.length, 1, "the requested module is loaded and verified on demand");
});

test("BAP boot recovery revalidates locales and provides after package and registry signatures are valid", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices, {
    id: "manifest.recovery", name: "Manifest Recovery"
  }), true);

  const appId = "manifest.recovery";
  const packagePrefix = "packages-v2/users/local/apps/" + appId + "/";
  const metaKey = packagePrefix + "meta";
  const meta = await storage.get(metaKey);
  const digestByPath = new Map(meta.fileDigests.map(item => [item.path, item.sha256]));
  const entries = new Map();
  for (const path of meta.entryPaths) {
    entries.set(path, await storage.get("packages-v2/blobs/" + digestByPath.get(path)));
  }
  const manifest = JSON.parse(new TextDecoder().decode(meta.manifestBytes));
  manifest.locales.path = "locales/{tag}.json";
  manifest.provides = { system_api: "not-an-array" };
  entries.set("manifest.json", new TextEncoder().encode(JSON.stringify(manifest)));

  // Re-sign the modified package with the trusted test publisher and re-seal registry metadata.
  const signature = await first.systemServices.signDemoPackage(entries);
  const signatureBytesLength = new TextEncoder().encode(signature + "\\n").byteLength;
  const nextMeta = {
    ...meta,
    signature,
    signatureBytesLength
  };
  const registryKey = await storage.getOrCreateCryptoKey("security/app-registry-hmac-v2", globalThis.crypto);
  const sealPayload = new TextEncoder().encode(JSON.stringify({
    schema: nextMeta.schema,
    appId,
    distribution: nextMeta.distribution,
    ownerUid: nextMeta.ownerUid,
    privilegeLevel: nextMeta.privilegeLevel,
    systemPackage: nextMeta.systemPackage === true,
    signature: nextMeta.signature,
    signatureBytesLength: nextMeta.signatureBytesLength,
    entryPaths: nextMeta.entryPaths,
    installMode: nextMeta.installMode,
    requestedCapabilities: nextMeta.requestedCapabilities || [],
    autoGrantedCapabilities: nextMeta.autoGrantedCapabilities || [],
    quarantineProfile: nextMeta.quarantineProfile || null
  }));
  nextMeta.seal = Array.from(new Uint8Array(
    await globalThis.crypto.subtle.sign("HMAC", registryKey, sealPayload)
  ), byte => byte.toString(16).padStart(2, "0")).join("");
  await storage.commit([
    { type: "put", key: packagePrefix + "files/manifest.json", value: entries.get("manifest.json") },
    { type: "put", key: metaKey, value: nextMeta }
  ]);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  assert.equal(recovered.core.apps.list().length, 0,
    "a valid publisher signature and registry HMAC cannot bypass manifest semantic validation");
  assert.equal(await storage.get(metaKey), null);
  const quarantined = await storage.list("packages-v2/quarantine/user/local/" + appId + "/");
  assert.equal(quarantined.length, 1);
  assert.equal(quarantined[0].value.reason, "E_INTEGRITY");
  assert.ok(recovered.kernel.audit.some(event =>
    event.type === "app.recovery.reject" && event.detail?.appId === appId
  ));
});

test("BAP recovery quarantines a package whose persisted file no longer matches its publisher signature", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  const file = await createDemoBap(first.systemServices);
  await first.core.installer.install(file, true);
  await storage.commit([{
    type: "put",
    key: "packages-v2/users/local/apps/demo.speaker/files/code/main.js",
    value: new TextEncoder().encode("export const compromised = true;")
  }]);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  assert.equal(recovered.core.apps.list().length, 0);
  assert.equal((await storage.list("packages-v2/system/apps/demo.speaker/")).length, 0);
  assert.equal((await storage.list("packages-v2/quarantine/user/local/demo.speaker/")).length, 1);
  assert.ok(recovered.kernel.audit.some(entry => entry.type === "app.recovery.reject"));
});


test("Permission grants persist across Kernel reconstruction and are revoked durably", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices), true, {
    mode: "isolation", distribution: "user", ownerUid: "alice"
  });
  await first.systemServices.setAppPermission("demo.speaker", "audio.out.speaker", true,
    { path: "speaker" }, "alice", "user");
  assert.equal((await storage.list("security/package-grants-v3/user/alice/alice/demo.speaker/")).length, 1,
    "only the explicit audio permission is stored; input.events is not auto-granted");

  const second = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await second.ready;
  const session = second.kernel.createSession({ appId: "demo.speaker", uid: "alice", sandboxMode: "standard" });
  assert.equal(second.kernel.hasGrant(session, "audio.out.speaker"), true);
  assert.equal(second.systemServices.permissionsSnapshot("alice").grants.length, 1,
    "no implicit input grant is restored alongside the explicit audio grant");
  assert.equal(second.kernel.hasGrant(session, "input.events"), false);
  await second.systemServices.setAppPermission("demo.speaker", "audio.out.speaker", false, {}, "alice", "user");
  assert.equal((await storage.list("security/package-grants-v3/user/alice/alice/demo.speaker/")).length, 0,
    "revoking the explicit audio grant leaves no hidden automatic input grant");

  const third = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await third.ready;
  const nextSession = third.kernel.createSession({ appId: "demo.speaker", uid: "alice", sandboxMode: "standard" });
  assert.equal(third.kernel.hasGrant(nextSession, "audio.out.speaker"), false);
});

test("Permission recovery quarantines grants with a modified HMAC-sealed scope", async () => {
  const storage = new MemoryDurableStateStore();
  const first = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await first.ready;
  await first.core.installer.install(await createDemoBap(first.systemServices), true, {
    mode: "isolation", distribution: "user", ownerUid: "alice"
  });
  await first.systemServices.setAppPermission("demo.speaker", "audio.out.speaker", true,
    { path: "speaker" }, "alice", "user");
  const grant = (await storage.list("security/package-grants-v3/user/alice/alice/demo.speaker/"))[0];
  await storage.commit([{
    type: "put", key: grant.key, value: { ...grant.value, scope: { path: "forged" } }
  }]);

  const recovered = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await recovered.ready;
  const session = recovered.kernel.createSession({ appId: "demo.speaker", uid: "alice", sandboxMode: "standard" });
  assert.equal(recovered.kernel.hasGrant(session, "audio.out.speaker"), false);
  assert.equal((await storage.list("security/package-grants-v3/user/alice/alice/demo.speaker/")).length, 0,
    "the failed explicit grant is quarantined without inventing an input grant");
  assert.equal((await storage.list("security/quarantine/package-grants/")).length, 1);
});


test("BAP update accepts privileged-only declarations for a Normal User package without exposing them", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const initial = await createDemoBap(env.systemServices, {
    id: "update.priv.boundary",
    name: "Update Privilege Boundary",
    version: "1.0.0",
    requested: ["audio.out.speaker"]
  });
  const installed = await env.core.installer.install(initial, true, {
    mode: "isolation",
    distribution: "user"
  });

  const update = await createDemoBap(env.systemServices, {
    id: "update.priv.boundary",
    name: "Update Privilege Boundary",
    version: "1.0.1",
    requested: ["system-api.dynarouter.edit"]
  });
  const updated = await env.core.installer.update(update, true);
  assert.equal(updated.version, "1.0.1");
  assert.equal(updated.distribution, "user");
  assert.equal(updated.privilegeLevel, "normal");
  assert.deepEqual(updated.requested, [],
    "privileged-only manifest declarations are omitted from a Normal package's effective request set");
  const ordinarySession = env.kernel.createSession({
    appId: installed.id, uid: "local", packageDistribution: "user"
  });
  assert.throws(() => env.core.policy.request(ordinarySession, "system-api.dynarouter.edit"),
    error => error.code === "EACCES");
  assert.equal(env.systemServices.pendingPermissionRequests().length, 0);
});

test("BAP manifest cannot request system-only Kernel and extension management capabilities", async () => {
  const env = createPrototypeEnvironment({ documentRef: null });
  await env.ready;
  const entries = new Map([
    ["manifest.json", JSON.stringify({
      id: "hostile.manager", name: "Hostile Manager", version: "1.0.0",
      requested: ["system-api.kernel.modules.manage"], provides: []
    })],
    ["code/main.js", "export const entry = true;"]
  ]);
  const signature = await env.systemServices.signDemoPackage(entries);
  entries.set("signature.sig", signature);
  const packageFile = named(createStoredZip(entries), "hostile.bap");
  await assert.rejects(env.core.installer.install(packageFile, true), error => error.code === "EACCES");
  assert.equal(env.systemServices.listInstalledApps().length, 0);
});

test("BAP install does not publish an in-memory app when durable registry commit fails", async () => {
  const base = new MemoryDurableStateStore();
  const leaseMap = new WeakMap();
  const storage = {
    persistent: false,
    get: key => base.get(key),
    list: prefix => base.list(prefix),
    listKeys: prefix => base.listKeys(prefix),
    getOrCreateCryptoKey: (key, crypto) => base.getOrCreateCryptoKey(key, crypto),
    acquireLease: async (key, options) => {
      const lease = await base.acquireLease(key, options);
      const wrapped = Object.freeze({
        renew: () => lease.renew(),
        release: () => lease.release(),
        commit: operations => {
          if (operations.some(item => item.key.startsWith("packages-v2/"))) {
            throw Object.assign(new Error("simulated durable commit failure"), { code: "EIO" });
          }
          return lease.commit(operations);
        }
      });
      leaseMap.set(wrapped, lease);
      return wrapped;
    },
    commitWithLeases: (leases, operations) => {
      if (operations.some(item => item.key.startsWith("packages-v2/"))) {
        throw Object.assign(new Error("simulated durable commit failure"), { code: "EIO" });
      }
      return base.commitWithLeases(leases.map(lease => leaseMap.get(lease) || lease), operations);
    },
    commit: operations => {
      if (operations.some(item => item.key.startsWith("packages-v2/"))) {
        throw Object.assign(new Error("simulated durable commit failure"), { code: "EIO" });
      }
      return base.commit(operations);
    }
  };
  const env = createPrototypeEnvironment({ documentRef: null, durableStateStore: storage });
  await env.ready;
  const file = await createDemoBap(env.systemServices);
  await assert.rejects(env.core.installer.install(file, true), error => error.code === "EIO");
  assert.equal(env.core.installer.list().length, 0);
});

test("BAP: HMAC invalidation rejects modified package content", async () => {
  const env = createPrototypeEnvironment();
  const original = await makeSignedArchive(env);
  const parsed = await readBapArchive(original);
  parsed.entries.set("code/main.js", new TextEncoder().encode("export const entry = false;"));
  const tampered = named(createStoredZip(parsed.entries), "tampered.bap");
  await assert.rejects(env.kernel.install(tampered), error => error.code === "E_INTEGRITY");
  assert.equal(env.core.installer.list().length, 0);
  assert.ok(env.kernel.audit.some(entry => entry.type === "app.install.reject"));
});

test("BAP: Zip Slip path is rejected before signature validation and audited", async () => {
  const env = createPrototypeEnvironment();
  const archive = await makeSignedArchive(env, { "code/a.js": "safe" });
  const bytes = replaceBytes(await archive.arrayBuffer(), "code/a.js", "../escape");
  const malicious = named(new Blob([bytes]), "slip.bap");
  await assert.rejects(env.kernel.install(malicious), error => error.code === "EACCES");
  assert.ok(env.kernel.audit.some(entry => entry.type === "app.install.reject" && entry.detail.reason === "EACCES"));
  assert.throws(() => normalizeBapPath("../escape"), error => error.code === "EACCES");
});

test("BAP: ZIP expanded-size limit is enforced before inflation", async () => {
  const env = createPrototypeEnvironment();
  const archive = await makeSignedArchive(env);
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let central = -1;
  for (let i = 0; i < bytes.length - 4; i++) {
    if (view.getUint32(i, true) === 0x02014b50) { central = i; break; }
  }
  assert.ok(central >= 0);
  view.setUint32(central + 24, 50 * 1024 * 1024 + 1, true);
  await assert.rejects(
    env.kernel.install(named(new Blob([bytes]), "oversized.bap")),
    error => error.code === "E_STATE_TOO_LARGE"
  );
  assert.ok(env.kernel.audit.some(entry => entry.type === "app.install.reject"));
});

test("BAP: 1001-file archive is rejected", async () => {
  const env = createPrototypeEnvironment();
  const entries = new Map([
    ["manifest.json", JSON.stringify({ id: "too.many", name: "Too many", version: "1.0.0", requested: [], provides: [] })],
    ["signature.sig", "dummy"]
  ]);
  for (let i = 0; i < 999; i++) entries.set("code/" + i + ".js", "x");
  await assert.rejects(
    readBapArchive(createStoredZip(entries)),
    error => error.code === "E_STATE_TOO_LARGE"
  );
});

test("BAP: extension and external signature must match", async () => {
  const env = createPrototypeEnvironment();
  const file = await createDemoBap(env.systemServices);
  const wrongExtension = named(file.slice(0, file.size, file.type), "package.zip");
  await assert.rejects(env.core.installer.preview(wrongExtension), error => error.code === "EINVAL");
  await assert.rejects(env.kernel.install(file, '{"signature":"wrong"}'), error => error.code === "E_INTEGRITY");
});

test("BAP: uninstall removes application and all UID-scoped app data", async () => {
  const env = createPrototypeEnvironment();
  const file = await createDemoBap(env.systemServices);
  const app = await env.core.installer.install(file, true, {
    mode: "isolation", distribution: "user", ownerUid: "alice"
  });
  const session = env.kernel.createSession({ appId: app.id, uid: "alice", packageDistribution: "user", sandboxMode: "standard" });
  await env.systemServices.setAppPermission(app.id, "files.user.read", true,
    { path: "app-data", mode: "read" }, "alice");
  await env.systemServices.setAppPermission(app.id, "files.user.write", true,
    { path: "app-data", mode: "write" }, "alice");
  const userDataPath = "/users/alice/scoped/user/alice/demo.speaker/data/profile.json";
  await env.kernel.writeFile(session, userDataPath, '{"theme":"dark"}');
  assert.equal((await env.kernel.readFile(session, userDataPath)).byteLength > 0, true);

  await env.core.installer.uninstall("demo.speaker", "alice", "user");
  assert.equal(env.core.installer.list().length, 0);
  assert.equal((await env.durableStore.list("fs/users/")).filter(item => item.value?.appId === "demo.speaker").length, 0,
    "uninstall removes every user's persistent file and special-node record atomically");
  await assert.rejects(
    env.kernel.readFile(session, userDataPath),
    error => error.code === "ESTALE"
  );
  assert.throws(() => env.kernel.createSession({
    appId: app.id, uid: "alice", packageDistribution: "user", sandboxMode: "standard"
  }), error => error.code === "ENOENT");
  assert.ok(env.kernel.audit.some(entry => entry.type === "app.uninstall.commit"));
});
