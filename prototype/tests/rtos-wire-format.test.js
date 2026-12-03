import test from "node:test";
import assert from "node:assert/strict";
import { encodeRtosEnvelope, decodeRtosEnvelope } from "../modules/rtos-wire-format.js";

test("RTOS wire format preserves nested typed arrays and binary views", () => {
  const input = {
    route: "audio.out.speaker",
    optional: undefined,
    counter: 9007199254740993n,
    payload: {
      samples: new Float32Array([0, 0.25, -0.5, 1]),
      bytes: new Uint8Array([0, 1, 128, 255]),
      nested: [{ enabled: true }, null]
    }
  };
  const encoded = encodeRtosEnvelope(input);
  const decoded = decodeRtosEnvelope(encoded);
  assert.equal(decoded.route, input.route);
  assert.equal(decoded.optional, undefined);
  assert.equal(decoded.counter, input.counter);
  assert.deepEqual(decoded.payload.samples, input.payload.samples);
  assert.deepEqual(decoded.payload.bytes, input.payload.bytes);
  assert.deepEqual(decoded.payload.nested, input.payload.nested);
});

test("RTOS wire format preserves typed-array offsets and ArrayBuffer values", () => {
  const source = new Uint8Array([8, 9, 10, 11, 12, 13]);
  const input = {
    view: new Uint16Array(source.buffer, 2, 2),
    buffer: source.buffer.slice(1, 4)
  };
  const decoded = decodeRtosEnvelope(encodeRtosEnvelope(input));
  assert.deepEqual(decoded.view, input.view);
  assert.deepEqual(new Uint8Array(decoded.buffer), new Uint8Array(input.buffer));
});

test("RTOS wire format refuses excessive payload, cycles and exotic objects", () => {
  assert.throws(() => encodeRtosEnvelope({ value: "x".repeat(1024) }, 100), /budget/);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => encodeRtosEnvelope(cyclic), /cycles/);
  assert.throws(() => encodeRtosEnvelope({ date: new Date() }), /plain objects/);
  assert.throws(() => encodeRtosEnvelope({ "__proto__": { polluted: true } }), /plain objects|unsafe/);
});
