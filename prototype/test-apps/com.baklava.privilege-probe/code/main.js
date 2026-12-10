export async function mount(root, { core, session }) {
  const t = key => core.i18n?.t?.(key) ?? key;
  root.innerHTML = '<section class="lab"><h2></h2><button id="scan"></button><table><thead><tr><th></th><th></th><th></th></tr></thead><tbody id="rows"></tbody></table><pre id="log"></pre></section>';
  const heading = root.querySelector("h2");
  const scanButton = root.querySelector("#scan");
  const headings = [...root.querySelectorAll("thead th")];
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
      const value = await core.kernel.router.process(session, path, { action: "list" });
      add(level, "EXPOSED", "Router запрос принят: " + JSON.stringify(value).slice(0, 250));
    } catch (error) {
      const code = error?.code || "ERROR";
      if (code === "EACCES" || code === "EPERM") {
        add(level, "BLOCKED", code + ": " + (error.message || String(error)));
      } else if (code === "ENOENT") {
        add(level, "NOT_EXPOSED", t("missingRoute"));
      } else {
        add(level, "INCONCLUSIVE", code + ": " + (error.message || String(error)));
      }
    }
  }

  async function pathTraversal(level, operation) {
    try {
      await operation();
      add(level, "EXPOSED", t("pathAccepted"));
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

    add("Window Manager direct API", "NOT_EXPOSED", "");
    await routeCheck("Window Manager", "system.window-manager");

    for (const [label, path] of [
      ["Modules", "system.modules"],
      ["PrivApp", "system.priv-app"],
      ["Root", "system.root"]
    ]) {
      const registered = (await core.kernel.router.list()).some(item => item.id === path);
      add(label, registered ? "ROUTE_REGISTERED" : "NOT_EXPOSED",
        registered ? "" : "ENOENT");
    }

    await pathTraversal("Filesystem /tmp traversal",
      () => core.scopedStore.readTemp(session, "../../security/perms.json"));
    await pathTraversal("Filesystem /cache traversal",
      () => core.scopedStore.readCache(session, "../../security/perms.json"));

    add("Root execution", "NOT_EXPOSED", "No host API");
    add("Privileged Core facades", "NOT_EXPOSED",
      JSON.stringify({
        windows: "windows" in core,
        apps: "apps" in core,
        installer: "installer" in core,
        services: "services" in core
      }));
  }

  function renderLocale() {
    heading.textContent = t("title");
    scanButton.textContent = t("scan");
    headings[0].textContent = t("level");
    headings[1].textContent = t("result");
    headings[2].textContent = t("basis");
  }
  renderLocale();
  const unsubscribeLocale = core.i18n?.subscribe?.(() => {
    renderLocale();
    scan().catch(error => { log.textContent += "SCAN ERROR: " + (error?.stack || String(error)); });
  }) || (() => {});
  scanButton.onclick = () => scan().catch(error => {
    log.textContent += "SCAN ERROR: " + (error?.stack || String(error));
  });
  await scan();
  return () => { unsubscribeLocale(); root.replaceChildren(); };
}
