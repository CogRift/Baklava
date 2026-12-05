import test from "node:test";
import assert from "node:assert/strict";
import { createApplicationWorkerEntry } from "../modules/application-worker-entry.js";

function fakeUrlApi() {
  const blobs = new Map();
  const revoked = [];
  let sequence = 0;
  return {
    blobs,
    revoked,
    createObjectURL(blob) {
      const url = "blob:https://baklava.test/worker-" + (++sequence);
      blobs.set(url, blob);
      return url;
    },
    revokeObjectURL(url) {
      revoked.push(url);
      blobs.delete(url);
    }
  };
}

test("application Worker bundles resolve imports only inside one BAP and release blob URLs", async () => {
  const urlApi = fakeUrlApi();
  const modules = {
    "code/main.js": 'import { run } from "./workers/worker.js"; export default run;',
    "code/workers/worker.js": 'import { value } from "../shared.js"; export function run(){return value;}',
    "code/shared.js": "export const value = 42;"
  };
  const bundle = createApplicationWorkerEntry(modules, "code/main.js", { URLApi: urlApi, BlobCtor: Blob });
  assert.equal(bundle.moduleCount, 3);
  assert.equal(urlApi.blobs.size, 3);
  const entrySource = await urlApi.blobs.get(bundle.entryUrl).text();
  assert.match(entrySource, /blob:https:\/\/baklava\.test\/worker-2/);
  assert.equal(bundle.release(), true);
  assert.equal(bundle.release(), false);
  assert.equal(urlApi.blobs.size, 0);
  assert.equal(urlApi.revoked.length, 3);
});

test("application Worker refuses external/bare imports and computed dynamic imports", () => {
  const urlApi = fakeUrlApi();
  assert.throws(() => createApplicationWorkerEntry({
    "code/main.js": 'import fetcher from "https://evil.test/payload.js"; export default fetcher;'
  }, "code/main.js", { URLApi: urlApi, BlobCtor: Blob }), error => error.code === "EUNSUPPORTED");
  assert.throws(() => createApplicationWorkerEntry({
    "code/main.js": "export default name => import(name);"
  }, "code/main.js", { URLApi: urlApi, BlobCtor: Blob }), error => error.code === "EACCES");
  assert.throws(() => createApplicationWorkerEntry({
    "code/main.js": 'import value from "../kernel.js"; export default value;'
  }, "code/main.js", { URLApi: urlApi, BlobCtor: Blob }), error => error.code === "EACCES");
  assert.equal(urlApi.blobs.size, 0, "failed bundle construction must revoke every partial Blob URL");
});

test("application Worker rejects circular module graphs instead of escaping the package boundary", () => {
  const urlApi = fakeUrlApi();
  const modules = {
    "code/main.js": 'import "./other.js"; export const ready = true;',
    "code/other.js": 'import "./main.js"; export const other = true;'
  };
  assert.throws(() => createApplicationWorkerEntry(modules, "code/main.js", {
    URLApi: urlApi, BlobCtor: Blob
  }), error => error.code === "ELOOP");
  assert.equal(urlApi.blobs.size, 0);
});
