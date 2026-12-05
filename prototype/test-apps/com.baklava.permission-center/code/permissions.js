export const APP_PERMISSIONS = Object.freeze([
  { id: "input.events", label: "Системный ввод и касания" },
  { id: "device.location", label: "Геолокация" },
  { id: "device.camera", label: "Камера" },
  { id: "process.memory.grow", label: "Дополнительная память" },
  { id: "process.detached.multiple", label: "Несколько независимых процессов" },
  { id: "audio.out.speaker", label: "Вывод звука" },
  { id: "audio.out.notification", label: "Звуковые уведомления" },
  { id: "audio.out.alarm", label: "Звуковые будильники" },
  { id: "audio.fx.process", label: "Обработка аудиосигнала" },
  { id: "files.user.read", label: "Собственные данные приложения (совместимость)" },
  { id: "files.user.write", label: "Собственные данные приложения (совместимость)" },
  { id: "files.home.read", label: "Чтение личных файлов" },
  { id: "files.home.write", label: "Изменение личных файлов" },
  { id: "files.app.read", label: "Чтение данных другого приложения" },
  { id: "files.app.write", label: "Изменение данных другого приложения" },
  { id: "fs.io.transform", label: "Преобразование файлов" },
  { id: "ui.design", label: "Обработка интерфейса" },
  { id: "application.screen.embed", label: "Встраивание экранов приложений" },
  { id: "network.egress", label: "Исходящие сетевые запросы" },
  { id: "network.configure", label: "Настройка сетевой обработки приложения" },
  { id: "system.app-inventory.read", label: "Список приложений" },
  { id: "system.localization", label: "Системная локализация" },
  { id: "system-api.dynarouter.read", label: "Чтение Router" },
  { id: "system-api.dynarouter.node.register", label: "Регистрация нод" },
  { id: "system-api.dynarouter.nodes.bulk-register", label: "Массовая регистрация нод" }
]);
export const SYSTEM_ONLY_PERMISSIONS = Object.freeze([
  { id:"system-api.kernel.modules.install", label:"Установка модулей Kernel" },
  { id:"system-api.kernel.modules.manage", label:"Управление модулями Kernel" },
  { id:"system-api.extensions.install", label:"Установка системных расширений" },
  { id:"system-api.extensions.manage", label:"Управление системными расширениями" },
  { id:"system-api.publishers.manage", label:"Управление доверием к издателям" },
  { id:"system-api.migrations.manage", label:"Управление миграциями" }
]);
const fail = message => { throw Object.assign(new Error(message), { code:"EINVAL" }); };
export function createPermissionScope(id, options = {}) {
  if (id === "audio.out.speaker" || id === "audio.out.notification" || id === "audio.out.alarm") return { path:id };
  if (id === "files.user.read") return { path:"app-data", mode:"read" };
  if (id === "files.user.write") return { path:"app-data", mode:"write" };
  if (id === "files.home.read" || id === "files.home.write") {
    return { path:"home", mode:id.endsWith(".read") ? "read" : "write" };
  }
  if (id === "files.app.read" || id === "files.app.write" || id === "application.screen.embed") {
    const targetAppId = options.targetAppId || "";
    const targetDistribution = options.targetDistribution || "";
    const targetOwnerUid = options.targetOwnerUid || "";
    const activityId = options.activityId || "";
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(targetAppId) ||
        !["system", "user"].includes(targetDistribution) ||
        !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(targetOwnerUid) ||
        (targetDistribution === "system" && targetOwnerUid !== "system") ||
        (targetDistribution === "user" && targetOwnerUid === "system") ||
        (id === "application.screen.embed" && !/^[a-z][a-z0-9._-]{0,63}$/.test(activityId))) {
      fail("Scoped permission requires exact target package identity");
    }
    if (id === "application.screen.embed") {
      return { targetAppId, targetDistribution, targetOwnerUid, activityId };
    }
    return { targetAppId, targetDistribution, targetOwnerUid,
      mode:id.endsWith(".read") ? "read" : "write" };
  }
  if (id === "network.egress") {
    const origin = options.origin || "https://example.com";
    const methods = String(options.methods || "GET").split(",").map(value=>value.trim().toUpperCase()).filter(Boolean);
    let parsed;
    try { parsed = new URL(origin); } catch { fail("Network origin must be a valid HTTPS origin"); }
    if (parsed.protocol !== "https:" || parsed.origin !== origin || parsed.username || parsed.password ||
        parsed.pathname !== "/" || parsed.search || parsed.hash) fail("Network permission requires an exact HTTPS origin");
    const allowed = new Set(["GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS"]);
    if (!methods.length || methods.some(method=>!allowed.has(method))) fail("Unsupported network method");
    return { origin, methods:[...new Set(methods)] };
  }
  if (APP_PERMISSIONS.some(item=>item.id===id)) return {};
  fail("Unknown or system-only permission: " + id);
}