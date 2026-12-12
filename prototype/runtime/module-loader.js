const moduleRoot = new URL("../", import.meta.url);
const htmlFragments = [
  "web/fragments/first-boot.html",
  "web/fragments/desktop-shell.html",
  "web/fragments/window-templates.html",
  "web/fragments/system-overlays.html",
  "web/fragments/runtime-notice.html"
];

export function resolveModuleURL(path) {
  if (typeof path !== "string" || !path.trim()) {
    throw new TypeError("A non-empty module path is required.");
  }
  const url = new URL(path.replace(/^\/+/, ""), moduleRoot);
  if (url.origin !== location.origin || !url.pathname.startsWith(moduleRoot.pathname)) {
    throw new TypeError("Baklava modules must resolve inside the same-origin /prototype/ tree.");
  }
  return url;
}

export async function fetchModuleFile(path, { as = "response", signal } = {}) {
  const url = resolveModuleURL(path);
  const response = await fetch(url, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-cache",
    signal
  });
  if (!response.ok) {
    throw new Error(`Module request failed (${response.status} ${response.statusText}): ${url.pathname}`);
  }
  if (as === "response") return response;
  if (as === "text") return response.text();
  if (as === "json") return response.json();
  if (as === "arrayBuffer") return response.arrayBuffer();
  if (as === "blob") return response.blob();
  throw new TypeError(`Unsupported module response type: ${as}`);
}

export async function importModule(path) {
  return import(resolveModuleURL(path).href);
}

function loadStylesheet(path, version) {
  const url = resolveModuleURL(`${path}?v=${version}`);
  return new Promise((resolve, reject) => {
    const existing = [...document.querySelectorAll('link[rel="stylesheet"][data-baklava-module]')]
      .find(link => link.dataset.baklavaModule === url.pathname);
    if (existing?.sheet) {
      resolve(existing);
      return;
    }
    const link = existing || document.createElement("link");
    link.rel = "stylesheet";
    link.href = url.href;
    link.dataset.baklavaModule = url.pathname;
    link.addEventListener("load", () => resolve(link), { once: true });
    link.addEventListener("error", () => reject(new Error(`Stylesheet failed to load: ${url.pathname}`)), { once: true });
    if (!existing) document.head.append(link);
  });
}

function loadClassicScript(path, version) {
  const url = resolveModuleURL(`${path}?v=${version}`);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url.href;
    script.async = true;
    script.addEventListener("load", () => resolve(script), { once: true });
    script.addEventListener("error", () => reject(new Error(`Script failed to load: ${url.pathname}`)), { once: true });
    document.head.append(script);
  });
}

function createFragment(markup, path, seenIds) {
  const template = document.createElement("template");
  template.innerHTML = markup;
  if (template.content.querySelector("script")) {
    throw new Error(`Executable scripts are not permitted inside HTML modules: ${path}`);
  }
  for (const element of template.content.querySelectorAll("[id]")) {
    const id = element.id;
    if (seenIds.has(id)) throw new Error(`Duplicate DOM id in HTML modules: ${id} (${path})`);
    seenIds.add(id);
  }
  return template.content;
}

export async function initializeRuntimeModules({ root = document.getElementById("baklava-root"), onStatus = () => {} } = {}) {
  if (!root) throw new Error("The root Baklava mount point is missing.");

  onStatus("Загрузка HTML-модулей");
  const fragmentMarkup = await Promise.all(htmlFragments.map(path => fetchModuleFile(path, { as: "text" })));
  const seenIds = new Set();
  const fragments = fragmentMarkup.map((markup, index) => createFragment(markup, htmlFragments[index], seenIds));

  onStatus("Загрузка CSS и локальных зависимостей");
  await Promise.all([
    loadStylesheet("web/styles.css", "0.8.16"),
    loadStylesheet("modules/editor-field.css", "0.1.2"),
    loadClassicScript("vendor/nacl-fast.min.js", "1")
  ]);

  root.replaceChildren(...fragments);
  root.removeAttribute("aria-busy");

  const host = Object.freeze({
    fetch: fetchModuleFile,
    import: importModule,
    resolve: resolveModuleURL
  });
  globalThis.BaklavaHostModules = host;

  onStatus("Запуск системной оболочки");
  await import("./host-entry.js?v=0.1.0");
  return host;
}
