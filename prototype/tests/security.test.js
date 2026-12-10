import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { ChecksumCache } from "../modules/checksum-cache.js";
import { createDemoUserSession } from "./helpers/system-packages.js";

async function makeSession(env, appId = "secure.demo", uid = "alice", requested = []) {
  return createDemoUserSession(env, { appId, uid, requested, sandboxMode: "standard" });
}

test("SEC-01 MUST_FAIL: protected /security root is hidden", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env);
  await assert.rejects(env.kernel.readFile(session, "/security/perms/secure.demo.bin"), e => e.code === "ENOENT");
  assert.ok(env.kernel.audit.some(entry => entry.type === "fs.authorization_denied"));
});

test("SEC-02 MUST_FAIL: traversal outside namespace is rejected", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env);
  await assert.rejects(env.kernel.readFile(session, "/tmp/scoped/alice/user/alice/secure.demo/../../sys/boot.json"), e => e.code === "EACCES");
  assert.ok(env.kernel.audit.some(entry => entry.type === "fs.authorization_denied"));
});

test("SEC-03 MUST_FAIL: one UID cannot read another user's scoped files", async () => {
  const env = createPrototypeEnvironment();
  const alice = await makeSession(env, "secure.demo", "alice");
  const bob = await makeSession(env, "secure.demo", "bob");
  await env.kernel.writeFile(alice, "/tmp/scoped/alice/user/alice/secure.demo/private.txt", "secret");
  await assert.rejects(env.kernel.readFile(bob, "/tmp/scoped/alice/user/alice/secure.demo/private.txt"), e => e.code === "ENOENT");
  assert.ok(env.kernel.audit.some(entry => entry.type === "fs.authorization_denied" && entry.uid === "bob"));
});

test("SEC-04 MUST_FAIL: route attach before capability grant is denied", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env);
  await assert.rejects(
    env.core.router.attach(session, "audio.out.speaker", { stateless: true, process: async frame => frame }),
    e => e.code === "EACCES"
  );
  assert.ok(env.kernel.audit.some(entry => entry.type === "authorization.denied" && entry.detail.operation === "router.attach"));
});

test("SEC-05 MUST_FAIL: another session cannot use a victim-owned FD", async () => {
  const env = createPrototypeEnvironment();
  const alice = await makeSession(env, "secure.demo", "alice");
  const bob = await makeSession(env, "secure.demo", "bob");
  await env.kernel.writeFile(alice, "/tmp/scoped/alice/user/alice/secure.demo/private.txt", "secret");
  const fd = env.kernel.openFile(alice, "/tmp/scoped/alice/user/alice/secure.demo/private.txt");
  await assert.rejects(env.kernel.readFd(bob, fd), e => e.code === "ESTALE");
  assert.ok(env.kernel.audit.some(entry => entry.type === "fd.access_denied" && entry.uid === "bob"));
});

test("SEC-06 MUST_FAIL: application cannot write directly into /vdom", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env);
  await assert.rejects(
    env.kernel.writeFile(session, "/vdom/nodes/alice/secure.demo/evil.json", "{}"),
    e => e.code === "EACCES"
  );
  assert.ok(env.kernel.audit.some(entry => entry.type === "fs.authorization_denied"));
});

test("SEC-07 MUST_FAIL: cache blob substitution is refused on read", async () => {
  const env = createPrototypeEnvironment();
  const cache = new ChecksumCache(env.systemServices);
  const object = await cache.put("module/secret", "trusted");
  env.testHooks.tamperCache(object.sha256, "substituted");
  await assert.rejects(cache.get("module/secret"), e => e.code === "E_INTEGRITY");
  assert.ok(env.kernel.audit.some(entry => entry.type === "cache.integrity_failure"));
});

test("SEC-08 MUST_FAIL: transform handler cannot substitute request token", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env, "secure.demo", "alice", ["fs.io.transform"]);
  const request = env.core.policy.request(session, "fs.io.transform");
  await env.permissionsUI.decide(request.requestId, true);
  await assert.rejects(
    env.modules.router.transform(session, {
      instanceId: "handler-a",
      transform: async ({ payload }) => ({ requestToken: "forged-token", payload })
    }, "source"),
    e => e.code === "EACCES"
  );
  assert.ok(env.kernel.audit.some(entry => entry.type === "transform.reject"));
});

test("SEC-09 MUST_FAIL: transform token replay cannot commit twice", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env, "secure.demo", "alice", ["fs.io.transform"]);
  const request = env.core.policy.request(session, "fs.io.transform");
  await env.permissionsUI.decide(request.requestId, true);
  let token;
  const handler = {
    instanceId: "handler-a",
    transform: async ({ requestToken, payload }) => {
      token = requestToken;
      return { requestToken, payload };
    }
  };
  await env.modules.router.transform(session, handler, "first");
  await assert.rejects(
    env.systemServices.consumeTransform(session, handler.instanceId, token),
    e => e.code === "EACCES"
  );
});

test("SEC-10 MUST_FAIL: token from another handler instance is rejected", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env, "secure.demo", "alice", ["fs.io.transform"]);
  const request = env.core.policy.request(session, "fs.io.transform");
  await env.permissionsUI.decide(request.requestId, true);
  const token = await env.systemServices.startTransform(session, "worker-A", { op: "test" });
  await assert.rejects(
    env.systemServices.consumeTransform(session, "worker-B", token),
    e => e.code === "EACCES"
  );
});

test("SEC-11 MUST_FAIL: revocation before transform commit blocks result", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env, "secure.demo", "alice", ["fs.io.transform"]);
  const request = env.core.policy.request(session, "fs.io.transform");
  await env.permissionsUI.decide(request.requestId, true);
  await assert.rejects(
    env.modules.router.transform(session, {
      instanceId: "handler-a",
      transform: async ({ requestToken, payload }) => {
        await env.core.policy.revoke(session, "fs.io.transform");
        return { requestToken, payload };
      }
    }, "uncommitted"),
    e => e.code === "EACCES"
  );
  assert.ok(env.kernel.audit.some(entry =>
    entry.type === "transform.reject" && entry.detail.reason === "grant_revoked_before_commit"
  ));
});

test("SEC-12 MUST_FAIL: unknown capability and isolation:off without privilege are denied", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env);
  assert.throws(() => env.core.policy.request(session, "root"), e =>
    e.code === "EACCES" && /Unknown or unsupported capability: root/.test(e.message));
  assert.throws(() => env.kernel.requestGrant(session, "system-api.kernel.modules.manage"), e =>
    e.code === "EACCES" && /system-api\.kernel\.modules\.manage/.test(e.message) && /system-only/.test(e.message));
  assert.ok(env.kernel.audit.some(entry => entry.type === "permission.reject"));
  assert.throws(() => env.kernel.createSession({
    appId: "untrusted.off", uid: "alice", sandboxMode: "off"
  }), e => e.code === "EACCES");
});

test("SEC-13 MUST_FAIL: scoped route grant cannot authorize a different route path", async () => {
  const env = createPrototypeEnvironment();
  const session = await makeSession(env, "secure.demo", "alice", ["audio.out.speaker"]);
  const request = env.core.policy.request(session, "audio.out.speaker", { path: "audio.out.speaker" });
  await env.permissionsUI.decide(request.requestId, true);
  assert.equal(env.core.policy.check(session, "audio.out.speaker", { path: "audio.out.speaker" }), true);
  assert.equal(env.core.policy.check(session, "audio.out.speaker", { path: "audio.out.other" }), false);
  await assert.rejects(
    env.core.router.process(session, "audio.out.speaker", { samples: new Float32Array(1) }),
    error => error.code === "ENOTCONN"
  );
});
