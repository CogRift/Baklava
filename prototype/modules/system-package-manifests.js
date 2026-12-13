/**
 * Trusted system package catalogue. Distribution and privilege are independent: these
 * records are global system packages with a privileged (but still sandboxed) profile.
 * bootstrapCapabilities are explicit non-dangerous capabilities issued during boot.
 */
export const SYSTEM_PACKAGE_MANIFESTS = Object.freeze([
  { id: "com.system.app-manager", name: "Application Manager Service", version: "0.2.8", requested: ["system.app-manager"], bootstrapCapabilities: ["system.app-manager"], role: "service", category: "system" },
  { id: "com.system.cache", name: "Cache Service", version: "0.1.2", requested: ["system.cache"], bootstrapCapabilities: ["system.cache"], role: "service", category: "system" },
  { id: "com.system.design", name: "Design Service", version: "0.2.10", requested: ["ui.design", "system.ui-design"], bootstrapCapabilities: ["ui.design", "system.ui-design"], role: "service", category: "development" },
  { id: "com.system.animation", name: "Animation Service", version: "0.1.0", requested: [], bootstrapCapabilities: [], role: "service", category: "system" },
  { id: "com.system.defaults", name: "Default Applications Service", version: "0.1.4", requested: ["system.default-apps"], bootstrapCapabilities: ["system.default-apps"], role: "service", category: "system" },
  { id: "com.system.desktop.grid", name: "Рабочий стол Baklava", version: "1.0.5", requested: [], bootstrapCapabilities: [], role: "ui", desktop: false, category: "system" },
  { id: "com.system.desktop.compact", name: "Компактный рабочий стол", version: "1.0.5", requested: [], bootstrapCapabilities: [], role: "ui", desktop: false, category: "system" },
  { id: "com.system.dynarouter.ui", name: "Graph Editor", version: "0.3.20", requested: ["system-api.dynarouter.read", "system-api.dynarouter.edit", "system-api.dynarouter.node.register", "system-api.dynarouter.nodes.bulk-register", "audio.fx.process", "fs.io.transform", "ui.design", "system.localization"], bootstrapCapabilities: ["system-api.dynarouter.read", "system-api.dynarouter.node.register", "audio.fx.process", "ui.design", "system.localization"], role: "ui", desktop: true, category: "development" },
  { id: "com.system.installer", name: "Application Installer", version: "0.2.16", requested: ["system.app-manager", "ui.design", "system.localization"], bootstrapCapabilities: ["system.app-manager", "ui.design", "system.localization"], role: "ui", desktop: true, category: "system" },
  { id: "com.system.localization", name: "Localization Service", version: "0.1.2", requested: ["system.localization"], bootstrapCapabilities: ["system.localization"], role: "service", category: "system" },
  { id: "com.system.network", name: "Network Service", version: "0.1.2", requested: ["system.network"], bootstrapCapabilities: ["system.network"], role: "service", category: "system" },
  { id: "com.system.permissions", name: "Permissions", version: "0.2.10", requested: ["system.permissions", "ui.design", "system.localization"], bootstrapCapabilities: ["system.permissions", "ui.design", "system.localization"], role: "permissions-manager", desktop: true, category: "security" },
  { id: "com.system.process-monitor", name: "Resource Monitor", version: "0.2.5", requested: ["system.processes"], bootstrapCapabilities: ["system.processes"], role: "service-ui", desktop: true, category: "system" },
  { id: "com.system.root-console", name: "Root JavaScript Console", version: "0.2.5", requested: ["ui.design"], bootstrapCapabilities: ["ui.design"], privilegeLevel: "root", role: "ui", desktop: true, category: "development" },
  { id: "com.system.root", name: "Root", version: "0.1.0", requested: ["ui.design"], bootstrapCapabilities: ["ui.design"], privilegeLevel: "root", role: "ui", desktop: true, category: "development" },
  { id: "com.system.settings", name: "System Settings", version: "0.1.7", requested: ["system.window-manager", "system.ui-design", "ui.design", "system.localization", "system.default-apps"], bootstrapCapabilities: ["system.window-manager", "system.ui-design", "ui.design", "system.localization", "system.default-apps"], role: "ui", desktop: true, category: "system" },
  { id: "com.system.ux", name: "UX Service", version: "0.1.8", requested: ["system.ui-design"], bootstrapCapabilities: ["system.ui-design"], role: "service", category: "system" },
  { id: "com.system.window-manager", name: "Window Manager Service", version: "0.1.2", requested: ["system.window-manager"], bootstrapCapabilities: ["system.window-manager"], role: "service", category: "system" },
  { id: "com.system.windows", name: "Window Manager UI", version: "0.1.5", requested: ["system.window-manager", "ui.design", "system.localization"], bootstrapCapabilities: ["system.window-manager", "ui.design", "system.localization"], role: "ui", desktop: true, category: "system" },
  { id: "com.system.volume", name: "Громкость", version: "0.1.8", requested: ["ui.design", "system.localization"], bootstrapCapabilities: ["ui.design", "system.localization"], role: "ui", desktop: true, category: "system" },
].map(item => Object.freeze({
  ...item,
  distribution: "system",
  ownerUid: "system",
  privilegeLevel: item.privilegeLevel || "privileged",
  baseImage: true,
  requested: Object.freeze([...new Set([...item.requested, "input.events"])]),
  bootstrapCapabilities: Object.freeze([...new Set(item.bootstrapCapabilities)])
})));
