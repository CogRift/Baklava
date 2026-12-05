/**
 * Kernel app-manager client facade.
 * Example: await appManager.install(bapBlob, signature); appManager.list().
 */
export class AppManager {
  #services;
  #listeners = new Set();

  constructor(systemServices) {
    this.#services = systemServices;
  }

  #emit(type, app) {
    const event = Object.freeze({ type, app: Object.freeze({ ...app }) });
    for (const listener of [...this.#listeners]) {
      try { listener(event); }
      catch (error) { console.error("AppManager subscriber failed", error); }
    }
  }

  subscribe(listener) {
    if (typeof listener !== "function") throw new TypeError("AppManager subscriber must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  // Forward a signed .bap archive to Kernel, then publish the committed app record.
  async install(stream, signature, options = {}) {
    const app = await this.#services.installPackage(stream, signature, options);
    this.#emit("installed", app);
    return app;
  }

  // Atomically update a signed package, its user data migrations and obsolete grants in Kernel.
  async update(appId, stream, signature) {
    const app = await this.#services.updatePackage(appId, stream, signature);
    this.#emit("updated", app);
    return app;
  }

  // Read only the registered application entry through the trusted app-manager service.
  readEntry(appId, path) {
    return this.#services.readInstalledEntry(appId, path);
  }

  // Move an installed package between the ordinary and privileged namespaces.
  async move(appId, target, confirmed = false) {
    const app = await this.#services.moveInstalledApp(appId, target, confirmed);
    this.#emit("moved", app);
    return app;
  }

  // Get the current installed application record by app-id.
  get(appId) {
    return this.#services.listInstalledApps().find(app => app.id === appId) ?? null;
  }

  // List installed applications from the Kernel registry.
  list() {
    return this.#services.listInstalledApps();
  }

  // List all installed packages, including system/base-image priv-app components.
  listPackages() {
    return this.#services.listInstalledPackages();
  }

  // Remove an installed application and its UID-scoped data through Kernel app-manager.
  async uninstall(appId) {
    const app = this.get(appId);
    const removed = await this.#services.uninstallPackage(appId);
    if (removed && app) this.#emit("uninstalled", app);
    return removed;
  }
}
