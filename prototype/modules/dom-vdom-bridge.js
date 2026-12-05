import { KernelError } from "./contracts.js";

const SAFE_TAGS = new Set(["section", "article", "div", "p", "span", "button", "ul", "li", "strong"]);
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function validateDescriptor(nodeId, descriptor) {
  if (!SAFE_ID.test(nodeId)) throw new KernelError("EINVAL", "Invalid node id");
  if (!descriptor || typeof descriptor !== "object" || !SAFE_TAGS.has(descriptor.tag)) {
    throw new KernelError("EINVAL", "Unsupported VDOM node descriptor");
  }
  if (descriptor.text != null && typeof descriptor.text !== "string") {
    throw new KernelError("EINVAL", "VDOM text must be a string");
  }
  const attrs = descriptor.attrs ?? {};
  if (!attrs || typeof attrs !== "object" || Array.isArray(attrs)) throw new KernelError("EINVAL");
  for (const [name, value] of Object.entries(attrs)) {
    if (/^on/i.test(name) || name.toLowerCase() === "srcdoc") throw new KernelError("EACCES", "Active attributes are forbidden");
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw new KernelError("EINVAL", "Invalid attribute value");
    }
  }
  return { tag: descriptor.tag, text: descriptor.text ?? "", attrs: { ...attrs } };
}

export class DomVdomBridge {
  #kernel;
  #services;

  constructor(kernel, systemServices) {
    this.#kernel = kernel;
    this.#services = systemServices;
  }

  async publish(session, nodeId, descriptor) {
    const safe = validateDescriptor(nodeId, descriptor);
    const tempPath = `/tmp/dom/${session.userUid || session.uid}/${session.packageDistribution || "user"}/${session.packageOwnerUid || session.uid}/${session.appId}/${nodeId}.json`;
    await this.#kernel.writeFile(session, tempPath, JSON.stringify(safe));
    const staged = JSON.parse(new TextDecoder().decode(await this.#kernel.readFile(session, tempPath)));
    const committed = await this.#services.vdomCommit(session, nodeId, validateDescriptor(nodeId, staged));
    return { ...committed, descriptor: staged };
  }

  read(session, nodeId) {
    return this.#services.vdomRead(session, nodeId);
  }
}
