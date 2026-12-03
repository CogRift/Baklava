import { sha256Hex } from "./checksum-cache.js";

function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ":" + canonical(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

function bytesFromHexOrArray(value) {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

export class ThreadgenCache {
  #services;
  #crypto;
  #version;

  constructor(systemServices, { cryptoProvider = globalThis.crypto, version = "prototype-1" } = {}) {
    this.#services = systemServices;
    this.#crypto = cryptoProvider;
    this.#version = version;
  }

  async loadOrRebuild({ appId, slot = "A", manifest, sources, compile }) {
    const inputDigest = await sha256Hex(canonical({ manifest, sources, version: this.#version }), this.#crypto);
    const key = slot + ":" + appId;
    const cached = await this.#services.compiledGet(key);
    let integrityFailure = null;

    if (cached && cached.meta?.inputDigest === inputDigest && cached.meta?.version === this.#version) {
      const payload = canonical({ meta: cached.meta, artifact: cached.artifact });
      const valid = await this.#services.verifyCompiled(
        new TextEncoder().encode(payload),
        bytesFromHexOrArray(cached.signature)
      );
      if (valid) return { artifact: cached.artifact, cache: "verified" };
      integrityFailure = "hmac_mismatch";
    } else if (cached) {
      integrityFailure = "input_or_version_mismatch";
    }

    if (integrityFailure) await this.#services.compiledIntegrityFailure(key, integrityFailure);
    await this.#services.compiledDelete(key);
    const artifact = await compile({ manifest, sources });
    const meta = { appId, slot, version: this.#version, inputDigest };
    const payload = canonical({ meta, artifact });
    const signature = new Uint8Array(await this.#services.signCompiled(new TextEncoder().encode(payload)));
    await this.#services.compiledPut(key, { meta, artifact, signature: Array.from(signature) });
    return { artifact, cache: cached ? "rebuilt-after-integrity-failure" : "built-on-miss" };
  }
}
