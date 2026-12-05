/**
 * Trusted built-in /priv-app manifest catalogue.
 *
 * bootstrapCapabilities are explicit, non-dangerous capabilities needed during trusted
 * system boot. Kernel issues them only to explicitly trusted critical base-image
 * components; ordinary Priv-app UI packages must request their own capabilities.
 * desktop controls launcher visibility independently from package namespace.
 */
export const PRIV_APP_MANIFESTS = Object.freeze([
  { id: "com.system.app-manager", name: "Application Manager Service", version: "0.2.2", requested: ["system.app-manager"], bootstrapCapabilities: ["system.app-manager"], role: "service", desktop: false },
  { id: "com.system.cache", name: "Cache Service", version: "0.1.0", requested: ["system.cache"], bootstrapCapabilities: ["system.cache"], role: "service", desktop: false },
  { id: "com.system.design", name: "Design Service", version: "0.2.1", requested: ["ui.design", "system.ui-design"], bootstrapCapabilities: ["ui.design", "system.ui-design"], role: "service", desktop: false },
  { id: "com.system.defaults", name: "Default Applications Service", version: "0.1.1", requested: ["system.default-apps"], bootstrapCapabilities: ["system.default-apps"], role: "service", desktop: false },
  { id: "com.system.desktop.grid", name: "Рабочий стол Baklava", version: "1.0.2", requested: [], bootstrapCapabilities: [], role: "ui", desktop: false },
  { id: "com.system.desktop.compact", name: "Компактный рабочий стол", version: "1.0.2", requested: [], bootstrapCapabilities: [], role: "ui", desktop: false },
  { id: "com.system.dynarouter.ui", name: "Graph Editor", version: "0.2.9", requested: ["system-api.dynarouter.read", "system-api.dynarouter.edit", "system-api.dynarouter.node.register", "system-api.dynarouter.nodes.bulk-register", "ui.design", "system.localization"], bootstrapCapabilities: ["system-api.dynarouter.read", "system-api.dynarouter.node.register", "ui.design", "system.localization"], role: "ui", desktop: true },
  { id: "com.system.installer", name: "Application Installer", version: "0.2.6", requested: ["system.app-manager", "ui.design", "system.localization"], bootstrapCapabilities: ["system.app-manager", "ui.design", "system.localization"], role: "ui", desktop: true },
  { id: "com.system.localization", name: "Localization Service", version: "0.1.0", requested: ["system.localization"], bootstrapCapabilities: ["system.localization"], role: "service", desktop: false },
  { id: "com.system.network", name: "Network Service", version: "0.1.0", requested: ["system.network"], bootstrapCapabilities: ["system.network"], role: "service", desktop: false },
  { id: "com.system.permissions", name: "Permissions", version: "0.2.4", requested: ["system.permissions", "ui.design", "system.localization"], bootstrapCapabilities: ["system.permissions", "ui.design", "system.localization"], role: "permissions-manager", desktop: true },
  { id: "com.system.process-monitor", name: "Resource Monitor", version: "0.2.2", requested: ["system.processes"], bootstrapCapabilities: ["system.processes"], role: "service-ui", desktop: true },
  { id: "com.system.root-console", name: "Root JavaScript Console", version: "0.2.1", requested: ["system-api.root.console", "ui.design"], bootstrapCapabilities: ["ui.design"], role: "ui", desktop: true },
  { id: "com.system.settings", name: "System Settings", version: "0.1.4", requested: ["system.window-manager", "system.ui-design", "ui.design", "system.localization", "system.default-apps"], bootstrapCapabilities: ["system.window-manager", "system.ui-design", "ui.design", "system.localization", "system.default-apps"], role: "ui", desktop: true },
  { id: "com.system.window-manager", name: "Window Manager Service", version: "0.1.0", requested: ["system.window-manager"], bootstrapCapabilities: ["system.window-manager"], role: "service", desktop: false },
  { id: "com.system.windows", name: "Window Manager UI", version: "0.1.2", requested: ["system.window-manager", "ui.design", "system.localization"], bootstrapCapabilities: ["system.window-manager", "ui.design", "system.localization"], role: "ui", desktop: true }
].map(item => Object.freeze({
  ...item,
  namespace: "priv-app",
  baseImage: true,
  requested: Object.freeze([...item.requested]),
  bootstrapCapabilities: Object.freeze([...item.bootstrapCapabilities])
})));
