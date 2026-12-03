export class PolicyClient {
  #kernel;
  constructor(kernel) { this.#kernel = kernel; }

  request(session, capability, scope = {}) {
    return this.#kernel.requestGrant(session, capability, scope);
  }

  check(session, capability, scope = {}) {
    return this.#kernel.hasGrant(session, capability, scope);
  }

  revoke(session, capability) {
    return this.#kernel.revokeGrant(session, capability);
  }

  async ensure(session, capability, scope = {}, { timeoutMs = 120000, pollMs = 120 } = {}) {
    if (typeof capability !== "string" || !capability) throw new TypeError("Permission capability is required");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300000 ||
        !Number.isInteger(pollMs) || pollMs < 50 || pollMs > 1000) {
      throw new TypeError("Invalid permission wait limits");
    }
    if (this.#kernel.hasGrant(session, capability, scope)) return { status: "granted", capability };
    const request = this.#kernel.requestGrant(session, capability, scope);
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
