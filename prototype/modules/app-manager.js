/**
 * Kernel app-manager client facade. All package operations address the stable
 * appId together with the caller UID and distribution; moving a package never
 * changes appId.
 */
export class AppManager {
  #services;
  #listeners = new Set();

  constructor(systemServices) { this.#services = systemServices; }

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

  async install(stream, signature, options = {}) {
    const app = await this.#services.installPackage(stream, signature, options);
    this.#emit("installed", app);
    return app;
  }

  async update(appId, stream, signature, uid = "local", distribution = null) {
    const app = await this.#services.updatePackage(appId, stream, signature, uid, distribution);
    this.#emit("updated", app);
    return app;
  }

  readEntry(appId, path, uid = "local", distribution = null) {
    return this.#services.readInstalledEntry(appId, path, uid, distribution);
  }

  async move(appId, targetDistribution, confirmed = false, uid = "local", targetOwnerUid = undefined,
      sourceDistribution = "user") {
    const ownerUid = targetDistribution === "system" ? "system" : (targetOwnerUid || uid);
    const app = await this.#services.moveInstalledApp(
      appId, sourceDistribution, targetDistribution, ownerUid, uid, confirmed
    );
    this.#emit("moved", app);
    return app;
  }

  get(appId, uid = "local", distribution = null) {
    return this.#services.listInstalledPackages(uid)
      .find(app => app.id === appId && (distribution === null || app.distribution === distribution)) ?? null;
  }

  list(uid = "local") { return this.#services.listInstalledApps(uid); }
  listPackages(uid = "local") { return this.#services.listInstalledPackages(uid); }

  async uninstall(appId, uid = "local", distribution = null, maintenanceConfirmed = false) {
    const app = this.get(appId, uid, distribution);
    const removed = await this.#services.uninstallPackage(appId, uid, distribution, maintenanceConfirmed);
    if (removed && app) this.#emit("uninstalled", app);
    return removed;
  }
}
