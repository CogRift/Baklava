export const APP_PERMISSIONS = Object.freeze([
  { id:"device.location", label:"Геолокация" },
  { id:"device.camera", label:"Камера" },
  { id:"audio.out.speaker", label:"Вывод звука" },
  { id:"files.user.read", label:"Чтение данных приложения" },
  { id:"files.user.write", label:"Изменение данных приложения" },
  { id:"fs.io.transform", label:"Преобразование файлов" },
  { id:"ui.design", label:"Обработка интерфейса" },
  { id:"network.egress", label:"Исходящие сетевые запросы" }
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
  if (id === "audio.out.speaker") return { path:id };
  if (id === "files.user.read") return { path:"app-data", mode:"read" };
  if (id === "files.user.write") return { path:"app-data", mode:"write" };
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
