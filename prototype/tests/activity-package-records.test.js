import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../runtime/bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";
import { validateActivityData } from "../modules/activity-manager.js";

const detailsActivity = (id = "details") => ({
  id,
  entry: "code/main.js",
  exported: true,
  embeddable: true,
  embeddableTo: ["com.consumer"],
  actions: ["com.example.action.SHOW"],
  mimeTypes: ["application/x-item"],
  launchMode: "standard",
  inputSchema: {
    type: "object",
    properties: { itemId: { type: "string", minLength: 1, maxLength: 64 } },
    required: ["itemId"],
    additionalProperties: false
  }
});

test("normalized activity descriptors survive BAP install, update and durable registry recovery", async () => {
  const store = new MemoryDurableStateStore();
  const env = createPrototypeEnvironment({ durableStateStore: store });
  await env.ready;

  const mainActivity = { id: "main", entry: "code/main.js", exported: true, screen: true, launchMode: "singleTask" };
  const packageV1 = await createDemoBap(env.systemServices, {
    id: "com.example.activity-records",
    name: "Activity Records",
    version: "1.0.0",
    requested: [],
    activities: [mainActivity, detailsActivity()]
  });
  await env.core.installer.install(packageV1, true, { mode: "isolation", target: "apps" });
  let record = env.systemServices.listInstalledApps().find(item => item.id === "com.example.activity-records");
  assert.deepEqual(record.activities.map(item => item.id), ["main", "details"]);
  assert.deepEqual(record.activities[1].inputSchema.required, ["itemId"]);
  assert.deepEqual(record.activities[1].embeddableTo, ["com.consumer"]);

  const packageV2 = await createDemoBap(env.systemServices, {
    id: "com.example.activity-records",
    name: "Activity Records",
    version: "2.0.0",
    requested: [],
    activities: [mainActivity, detailsActivity("details-v2")]
  });
  await env.core.installer.update(packageV2, true);
  record = env.systemServices.listInstalledApps().find(item => item.id === "com.example.activity-records");
  assert.deepEqual(record.activities.map(item => item.id), ["main", "details-v2"]);

  const recovered = createPrototypeEnvironment({ durableStateStore: store });
  await recovered.ready;
  const restored = recovered.systemServices.listInstalledApps().find(item => item.id === "com.example.activity-records");
  assert.deepEqual(restored.activities.map(item => item.id), ["main", "details-v2"]);
  assert.equal(restored.activities[1].entry, "code/main.js");
  assert.deepEqual(restored.activities[1].inputSchema.required, ["itemId"]);
});


test("Activity input schemas enforce bounded safe string patterns at launch and embedding", () => {
  const activity = { inputSchema: {
    type: "object",
    properties: {
      documentId: { type: "string", minLength: 36, maxLength: 36, pattern: "^doc-[a-f0-9]{32}$" }
    },
    required: ["documentId"], additionalProperties: false
  } };
  assert.equal(validateActivityData(activity, { documentId: "doc-" + "a".repeat(32) }).documentId,
    "doc-" + "a".repeat(32));
  for (const documentId of ["doc-" + "g".repeat(32), "../" + "a".repeat(33), "doc-short"]) {
    assert.throws(() => validateActivityData(activity, { documentId }), { code: "EINVAL" });
  }
  assert.throws(() => validateActivityData(activity, {
    documentId: "doc-" + "a".repeat(32), path: "home/secret"
  }), { code: "EINVAL" });
});
