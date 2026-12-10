import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { packageDataRoot, packageRegistryKey } from "../modules/package-identity.js";
import { ScopedStore } from "../modules/scoped-store.js";

test("child sessions inherit package identity and resolved sandbox mode", async () => {
  const env = createPrototypeEnvironment({ documentRef: null, privilegedAppManifests: [] });
  await env.ready;
  const parent = env.kernel.createSession({
    appId: "identity.parent", uid: "alice", userUid: "alice", sandboxMode: "strict"
  });
  const child = env.kernel.createSession({
    appId: "identity.parent", uid: "alice", userUid: "alice",
    parentSession: parent, sandboxMode: "standard"
  });
  assert.equal(child.appId, parent.appId);
  assert.equal(child.uid, parent.uid);
  assert.equal(child.userUid, parent.userUid);
  assert.equal(child.packageDistribution, parent.packageDistribution);
  assert.equal(child.packageOwnerUid, parent.packageOwnerUid);
  assert.equal(child.sandboxMode, "strict");

  const attemptedEscalation = env.kernel.createSession({
    appId: "identity.parent", uid: "alice", userUid: "alice",
    parentSession: parent, sandboxMode: "root"
  });
  assert.equal(attemptedEscalation.sandboxMode, "strict");
  assert.throws(() => env.kernel.createSession({
    appId: "identity.other", uid: "alice", userUid: "alice", parentSession: parent
  }), /inherit its parent/i);
});

test("package data and runtime-scoped paths include full distribution identity", async () => {
  const systemRecord = { id: "com.example.shared", distribution: "system", ownerUid: "system" };
  const userRecord = { id: "com.example.shared", distribution: "user", ownerUid: "alice" };
  assert.notEqual(packageRegistryKey(systemRecord), packageRegistryKey(userRecord));
  assert.notEqual(packageDataRoot("alice", systemRecord), packageDataRoot("alice", userRecord));
  assert.notEqual(packageDataRoot("alice", systemRecord), packageDataRoot("bob", systemRecord));

  const aliceSystem = { uid: "system", userUid: "alice", appId: "com.example.shared",
    packageDistribution: "system", packageOwnerUid: "system" };
  const bobSystem = { ...aliceSystem, userUid: "bob" };
  const aliceUser = { uid: "alice", userUid: "alice", appId: "com.example.shared",
    packageDistribution: "user", packageOwnerUid: "alice" };
  const writtenPaths = [];
  const scoped = new ScopedStore({
    writeFile(_session, path) { writtenPaths.push(path); return path; },
    readFile(_session, path) { return path; }
  });
  const aliceSystemPath = await scoped.writeTemp(aliceSystem, "cache.bin", "a");
  const bobSystemPath = await scoped.writeTemp(bobSystem, "cache.bin", "b");
  const aliceUserPath = await scoped.writeTemp(aliceUser, "cache.bin", "c");
  assert.equal(writtenPaths.length, 3);
  assert.notEqual(aliceSystemPath, bobSystemPath);
  assert.notEqual(aliceSystemPath, aliceUserPath);
  assert.match(aliceSystemPath, /^\/tmp\/scoped\/alice\/system\/system\/com\.example\.shared\//);
  assert.match(bobSystemPath, /^\/tmp\/scoped\/bob\/system\/system\/com\.example\.shared\//);
});
