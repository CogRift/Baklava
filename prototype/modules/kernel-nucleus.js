import { KernelError } from "./contracts.js";

/**
 * Bootstrap-owned trust nucleus for the mock Kernel.
 *
 * The Nucleus intentionally exposes no implementation objects through the
 * application Core facade. Its Module Manager is a trusted supervisor API.
 */
export class KernelNucleus {
  #kernel;
  #moduleManager;
  #systemExtensions;
  #migrationRunner;
  #state = "ready";
  #startupError = null;
  #ready;
  #startedAt = Date.now();

  constructor({ kernel, moduleManager, systemExtensions = null, migrationRunner = null, recovery = null } = {}) {
    if (!kernel || typeof kernel.hasGrant !== "function") {
      throw new TypeError("Kernel Nucleus requires the Kernel authority provider");
    }
    if (!moduleManager || typeof moduleManager.install !== "function" ||
        typeof moduleManager.call !== "function" || typeof moduleManager.dispose !== "function") {
      throw new TypeError("Kernel Nucleus requires a supervised Module Manager");
    }
    this.#kernel = kernel;
    this.#moduleManager = moduleManager;
    this.#systemExtensions = systemExtensions;
    this.#migrationRunner = migrationRunner;
    this.#ready = recovery
      ? Promise.resolve(recovery).then(
        result => {
          const failures = Array.isArray(result)
            ? result.flatMap(item => item?.failed || [])
            : [];
          if (failures.length) {
            this.#state = "degraded";
            this.#startupError = Object.freeze({
              code: "ERECOVERY",
              message: failures.length + " persisted extension record(s) were quarantined",
              failures: Object.freeze(failures.map(item => Object.freeze({
                id: item.id, code: item.code, message: item.message
              })))
            });
          } else {
            this.#state = "ready";
          }
          return Object.freeze({ ready: true, degraded: failures.length > 0, result });
        },
        error => {
          this.#state = "degraded";
          this.#startupError = {
            code: typeof error?.code === "string" ? error.code : "EIO",
            message: String(error?.message || error).slice(0, 2000)
          };
          return Object.freeze({ ready: false, error: this.#startupError });
        }
      )
      : Promise.resolve(Object.freeze({ ready: true, result: null }));
  }

  get ready() { return this.#ready; }

  get modules() {
    this.#assertAvailable();
    return this.#moduleManager;
  }

  get extensions() {
    this.#assertAvailable();
    if (!this.#systemExtensions) throw new KernelError("ENOSYS", "System Extension Manager is not configured");
    return this.#systemExtensions;
  }

  get migrations() {
    this.#assertAvailable();
    if (!this.#migrationRunner) throw new KernelError("ENOSYS", "Kernel Migration Runner is not configured");
    return this.#migrationRunner;
  }

  status() {
    return Object.freeze({
      state: this.#state,
      startupError: this.#startupError,
      abiVersion: "1.0",
      uptimeMs: Math.max(0, Date.now() - this.#startedAt),
      moduleGeneration: this.#moduleManager.generation,
      modules: this.#moduleManager.list(),
      retiredModules: this.#moduleManager.list({ includeRetired: true })
        .filter(item => item.state === "draining" || item.state === "failed")
        .length,
      extensions: this.#systemExtensions?.status() || null,
      migrationRoots: this.#migrationRunner?.listRoots() || []
    });
  }

  async shutdown(actor) {
    await this.#ready;
    this.#assertAvailable();
    if (!this.#kernel.hasGrant(actor, "system-api.kernel.modules.manage")) {
      throw new KernelError("EACCES", "Kernel Nucleus shutdown requires the module-management capability");
    }
    this.#state = "stopping";
    try {
      if (this.#systemExtensions) await this.#systemExtensions.enterSafeMode(actor);
      await this.#moduleManager.dispose();
      this.#state = "stopped";
      return this.status();
    } catch (error) {
      this.#state = "degraded";
      throw error;
    }
  }

  #assertAvailable() {
    if (this.#state !== "ready" && this.#state !== "degraded") {
      throw new KernelError("ESHUTDOWN", "Kernel Nucleus is not accepting module operations");
    }
  }
}
