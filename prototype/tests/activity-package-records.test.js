import test from "node:test";
import assert from "node:assert/strict";
import { createPrototypeEnvironment } from "../bootstrap.js";
import { createDemoBap } from "../modules/system-installer.js";
import { MemoryDurableStateStore } from "../modules/durable-state-store.js";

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

  const packageV1 = await createDemoBap(env.systemServices, {
    id: "com.example.activity-records",
    name: "Activity Records",
    version: "1.0.0",
    requested: [],
    activities: [detailsActivity()]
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
    activities: [detailsActivity("details-v2")]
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
