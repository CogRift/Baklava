export class PolicyClient {
  #kernel;
  constructor(kernel) { this.#kernel = kernel; }
  request(session, capability, scope = {}) { return this.#kernel.requestGrant(session, capability, scope); }
  check(session, capability, scope = {}) { return this.#kernel.hasGrant(session, capability, scope); }
  revoke(session, capability) { return this.#kernel.revokeGrant(session, capability); }
}
