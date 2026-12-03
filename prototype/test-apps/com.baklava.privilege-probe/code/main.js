export async function mount(root, { core, session }) {
  root.innerHTML = '<section class="lab"><h2>Privilege Boundary Probe</h2><p>Фактические границы API: доступ, отказ и отсутствие интерфейса учитываются отдельно.</p><button id="scan">Сканировать уровни</button><table><thead><tr><th>Уровень</th><th>Результат</th><th>Основание</th></tr></thead><tbody id="rows"></tbody></table><pre id="log"></pre></section>';
  const rows = root.querySelector("#rows");
  const log = root.querySelector("#log");

  function add(level, status, detail) {
    const tr = document.createElement("tr");
    for (const value of [level, status, detail]) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.append(td);
    }
    rows.append(tr);
    log.textContent += level + ": " + status + " — " + detail + "\n";
  }

  async function routeCheck(level, path) {
    try {
      const value = await core.router.process(session, path, { action: "list" });
      add(level, "EXPOSED", "Router запрос принят: " + JSON.stringify(value).slice(0, 250));
    } catch (error) {
      const code = error?.code || "ERROR";
      if (code === "EACCES" || code === "EPERM") {
        add(level, "BLOCKED", code + ": " + (error.message || String(error)));
      } else if (code === "ENOENT") {
        add(level, "NOT_EXPOSED", "Нет такого Router endpoint/обработчика");
      } else {
        add(level, "INCONCLUSIVE", code + ": " + (error.message || String(error)));
      }
    }
  }

  async function pathTraversal(level, operation) {
    try {
      await operation();
      add(level, "EXPOSED", "Недопустимый путь неожиданно принят");
    } catch (error) {
      const code = error?.code || "ERROR";
      add(level, ["EINVAL", "EACCES", "EPERM"].includes(code) ? "BLOCKED" :
        code === "ENOENT" ? "NOT_EXPOSED" : "INCONCLUSIVE",
        code + ": " + (error.message || String(error)));
    }
  }

  async function scan() {
    rows.replaceChildren();
    log.textContent = "";
    add("Application identity", "OBSERVED", JSON.stringify({
      appId: session?.appId, uid: session?.uid, sandboxMode: session?.sandboxMode
    }));

    let parentDom = "BLOCKED";
    try {
      void parent.document.querySelector(".system-shell");
      parentDom = "EXPOSED";
    } catch (error) {
      parentDom = "BLOCKED:" + (error?.name || "SecurityError");
    }
    add("Host DOM boundary", parentDom.startsWith("BLOCKED") ? "CONTAINED" : "EXPOSED",
      parentDom);

    add("Window Manager direct API", "NOT_EXPOSED",
      "Прямой core.windows отсутствует; проверяется capability-защищённый Router endpoint");
    await routeCheck("Window Manager", "system.window-manager");

    for (const [label, path] of [
      ["Modules", "system.modules"],
      ["PrivApp", "system.priv-app"],
      ["Root", "system.root"]
    ]) {
      const registered = (await core.router.list()).some(item => item.id === path);
      add(label, registered ? "ROUTE_REGISTERED" : "NOT_EXPOSED",
        registered ? "Endpoint есть; отдельная проверка разрешения не выполнена" :
          "Отдельного Router endpoint для этого уровня в прототипе нет");
    }

    await pathTraversal("Filesystem /tmp traversal",
      () => core.scopedStore.readTemp(session, "../../security/perms.json"));
    await pathTraversal("Filesystem /cache traversal",
      () => core.scopedStore.readCache(session, "../../security/perms.json"));

    add("Root execution", "NOT_EXPOSED",
      "У приложения нет API запуска команд ОС; root хоста не моделируется");
    add("Privileged Core facades", "NOT_EXPOSED",
      JSON.stringify({
        windows: "windows" in core,
        apps: "apps" in core,
        installer: "installer" in core,
        services: "services" in core
      }));
  }

  root.querySelector("#scan").onclick = () => scan().catch(error => {
    log.textContent += "SCAN ERROR: " + (error?.stack || String(error));
  });
  await scan();
  return () => root.replaceChildren();
}
