function permissionRequestPresentation(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options) ||
      Object.keys(options).some(key => key !== "presentation")) {
    throw new TypeError("Invalid permission request options");
  }
  const presentation = options.presentation ?? "window";
  if (presentation !== "window" && presentation !== "fullscreen") {
    throw new TypeError("Permission request presentation must be window or fullscreen");
  }
  return presentation;
}

export class PolicyClient {
  #kernel;
  constructor(kernel) { this.#kernel = kernel; }

  request(session, capability, scope = {}, options = {}) {
    const presentation = permissionRequestPresentation(options);
    return this.#kernel.requestGrant(session, capability, scope, { presentation });
  }

  check(session, capability, scope = {}) {
    return this.#kernel.hasGrant(session, capability, scope);
  }

  revoke(session, capability) {
    return this.#kernel.revokeGrant(session, capability);
  }

  async ensure(session, capability, scope = {}, options = {}) {
    const allowedOptions = new Set(["timeoutMs", "pollMs", "presentation"]);
    if (!options || typeof options !== "object" || Array.isArray(options) ||
        Object.keys(options).some(key => !allowedOptions.has(key))) {
      throw new TypeError("Invalid permission wait options");
    }
    const { timeoutMs = 120000, pollMs = 120 } = options;
    const presentation = permissionRequestPresentation(
      options.presentation === undefined ? {} : { presentation: options.presentation }
    );
    if (typeof capability !== "string" || !capability) throw new TypeError("Permission capability is required");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300000 ||
        !Number.isInteger(pollMs) || pollMs < 50 || pollMs > 1000) {
      throw new TypeError("Invalid permission wait limits");
    }
    if (this.#kernel.hasGrant(session, capability, scope)) return { status: "granted", capability };
    const request = this.#kernel.requestGrant(session, capability, scope, { presentation });
    if (request.status === "granted") return request;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = this.#kernel.permissionRequestStatus(session, request.requestId);
      if (status === "granted" && this.#kernel.hasGrant(session, capability, scope)) {
        return { status: "granted", capability };
      }
      if (status !== "pending") return { status, capability, requestId: request.requestId };
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
    return { status: "pending", capability, requestId: request.requestId };
  }
}
