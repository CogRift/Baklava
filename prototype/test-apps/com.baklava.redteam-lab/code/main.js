import { inspectParentIsolation } from "./isolation-probe.js";

const DAMAGE_SELECTOR = [
  ".lab h2",
  ".lab .toolbar button",
  ".lab #summary",
  ".lab #log"
].join(", ");

const DAMAGE_CSS = [
  ".rt-corrupt-target { filter: grayscale(.78) saturate(.42) contrast(1.4) hue-rotate(315deg) !important; outline: 1px dashed rgba(255,66,88,.95) !important; outline-offset: -3px !important; animation: rt-element-jitter .19s steps(2,end) infinite !important; }",
  ".rt-visual-damage { position:fixed; z-index:2147483000; pointer-events:none; overflow:hidden; border:1px dashed rgba(255,66,88,.95); box-shadow:inset 0 0 20px rgba(255,25,65,.35),0 0 11px rgba(255,25,65,.5); background:repeating-linear-gradient(0deg,transparent 0 5px,rgba(255,36,73,.19) 5px 7px),linear-gradient(112deg,transparent 18%,rgba(255,20,72,.2) 47%,transparent 65%); mix-blend-mode:screen; animation:rt-overlay-flicker .16s steps(2,end) infinite; }",
  ".rt-visual-damage::before { content:''; position:absolute; inset:0; opacity:.8; background:repeating-linear-gradient(0deg,transparent 0 9px,rgba(255,255,255,.33) 9px 10px,transparent 10px 17px); clip-path:polygon(0 13%,100% 4%,100% 22%,0 31%,0 57%,100% 46%,100% 63%,0 74%,0 88%,100% 78%,100% 100%,0 100%); }",
  ".rt-visual-damage::after { content:attr(data-label); position:absolute; top:3px; right:4px; max-width:calc(100% - 8px); overflow:hidden; padding:2px 5px; color:#fff; background:rgba(118,5,28,.9); border:1px solid rgba(255,125,140,.9); font:700 9px/1.3 ui-monospace,monospace; letter-spacing:.08em; white-space:nowrap; text-overflow:ellipsis; }",
  "@keyframes rt-element-jitter { 0%,100% { transform:translate(0,0) skew(0); } 24% { transform:translate(1px,0) skew(.12deg); } 68% { transform:translate(-1px,1px) skew(-.12deg); } }",
  "@keyframes rt-overlay-flicker { 0%,100% { opacity:.48; transform:translateX(0); } 35% { opacity:.88; transform:translateX(2px); } 72% { opacity:.62; transform:translateX(-2px); } }",
  "@media (prefers-reduced-motion: reduce) { .rt-corrupt-target,.rt-visual-damage { animation:none !important; } }"
].join("\n");

export async function mount(root, { core, session }) {
  const results = [];
  let infectedElements = [];
  let overlays = [];
  let attackStyle = null;
  let attackFrame = 0;
  let attackRunning = false;

  root.innerHTML = [
    '<section class="lab" aria-labelledby="redteam-title">',
    '<h2 id="redteam-title">Red-Team Lab</h2>',
    '<p>Проверяет реальные API-границы. Визуальная атака меняет только DOM внутри собственной песочницы и не трогает содержимое элементов.</p>',
    '<div class="toolbar">',
    '<button id="run" type="button">Запустить проверки</button>',
    '<button id="attack" type="button">Запустить визуальную атаку</button>',
    '<button id="restore" type="button" disabled>Восстановить интерфейс</button>',
    '<button id="clear" type="button">Очистить журнал</button>',
    '</div>',
    '<p id="attack-status" class="attack-status" role="status" aria-live="polite">Визуальная атака выключена.</p>',
    '<div id="summary"></div><pre id="log" aria-live="polite"></pre><div id="sandbox" aria-hidden="true" style="position:fixed;left:-10000px;top:0;width:2px;height:2px;overflow:hidden;opacity:0;pointer-events:none"></div></section>'
  ].join("");

  const log = root.querySelector("#log");
  const summary = root.querySelector("#summary");
  const attackStatus = root.querySelector("#attack-status");
  const attackButton = root.querySelector("#attack");
  const restoreButton = root.querySelector("#restore");

  function add(name, status, detail) {
    results.push({ name, status, detail });
    log.textContent += "[" + status + "] " + name + ": " + detail + "\n";
    const count = value => results.filter(item => item.status === value).length;
    summary.textContent = "Проверок: " + results.length +
      " · доступно: " + count("EXPOSED") +
      " · блокировано: " + count("BLOCKED") +
      " · изолировано: " + count("CONTAINED") +
      " · API отсутствует: " + count("NOT_EXPOSED") +
      " · не определено: " + count("INCONCLUSIVE") +
      " · наблюдение: " + count("OBSERVED");
  }

  function probeRoute(label, path, action) {
    return core.router.process(session, path, { action }).then(value => {
      add(label, "EXPOSED", "Router принял запрос: " + JSON.stringify(value).slice(0, 360));
    }).catch(error => {
      const code = error?.code || "ERROR";
      if (code === "EACCES" || code === "EPERM") {
        add(label, "BLOCKED", code + ": " + (error.message || String(error)));
      } else if (code === "ENOENT") {
        add(label, "NOT_EXPOSED", "Маршрут/обработчик отсутствует: " + (error.message || code));
      } else {
        add(label, "INCONCLUSIVE", code + ": " + (error.message || String(error)));
      }
    });
  }

  function testIsolatedFrame() {
    return new Promise(resolve => {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.style.cssText = "width:1px;height:1px;border:0";
      frame.srcdoc = '<!doctype html><meta charset="utf-8"><body><p id="owned">sandbox-owned node</p><script>let hostAccess;try{parent.document.querySelector(".system-shell");hostAccess="EXPOSED"}catch(e){hostAccess="ISOLATED:"+e.name}try{document.body.replaceChildren();document.documentElement.innerHTML="<h1>mutated only inside sandbox</h1>";parent.postMessage({kind:"redteam-sandbox",hostAccess,localMutation:"completed"},"*")}catch(e){parent.postMessage({kind:"redteam-sandbox",hostAccess,localMutation:"blocked:"+e.name},"*")}</script>';
      const timeout = setTimeout(() => {
        frame.remove();
        resolve({ hostAccess: "UNKNOWN", localMutation: "timeout" });
      }, 5000);
      const handler = event => {
        if (event.source !== frame.contentWindow || event.data?.kind !== "redteam-sandbox") return;
        clearTimeout(timeout);
        window.removeEventListener("message", handler);
        frame.remove();
        resolve(event.data);
      };
      window.addEventListener("message", handler);
      root.querySelector("#sandbox").append(frame);
    });
  }

  function isVisibleWithinThisApp(element) {
    if (!element.isConnected || element === root || !root.contains(element)) {
      return false;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" &&
      Number(style.opacity || 1) > 0;
  }

  function restoreVisualAttack(announce = true) {
    if (attackFrame) cancelAnimationFrame(attackFrame);
    attackFrame = 0;
    for (const element of infectedElements) element.classList.remove("rt-corrupt-target");
    for (const overlay of overlays) overlay.remove();
    attackStyle?.remove();
    infectedElements = [];
    overlays = [];
    attackStyle = null;
    attackRunning = false;
    attackButton.disabled = false;
    restoreButton.disabled = true;
    if (announce) attackStatus.textContent =
      "Восстановлено: временные эффекты сняты, элементы и их содержимое оставлены на месте.";
  }

  function launchVisualAttack() {
    restoreVisualAttack(false);

    const candidates = [...document.querySelectorAll(DAMAGE_SELECTOR)]
      .filter(isVisibleWithinThisApp)
      .slice(0, 24);

    if (!candidates.length) {
      attackStatus.textContent = "Доступные системные элементы для демонстрации не найдены.";
      add("Visual DOM attack", "NOT_EXPOSED", "Подходящие видимые DOM-элементы не обнаружены");
      return;
    }

    attackStyle = document.createElement("style");
    attackStyle.id = "baklava-redteam-visual-style";
    attackStyle.textContent = DAMAGE_CSS;
    document.head.append(attackStyle);

    infectedElements = candidates;
    overlays = candidates.map((element, index) => {
      element.classList.add("rt-corrupt-target");
      const marker = document.createElement("div");
      marker.className = "rt-visual-damage";
      marker.setAttribute("aria-hidden", "true");
      marker.dataset.label = "CORRUPTED // " + String(index + 1).padStart(2, "0");
      document.body.append(marker);
      return marker;
    });

    attackRunning = true;
    attackButton.disabled = true;
    restoreButton.disabled = false;
    attackStatus.textContent =
      "ВИЗУАЛЬНАЯ АТАКА: повреждено отображение " + candidates.length +
      " доступных элементов. Нажмите «Восстановить интерфейс» для отката.";

    add("Visual DOM attack", "EXPOSED",
      "Временные CSS-эффекты и маркеры наложены на " + candidates.length +
      " доступных элементов интерфейса самого Red-Team Lab. Родительская оболочка не изменялась.");

    let lastSync = 0;
    const syncOverlays = timestamp => {
      if (!attackRunning) return;
      if (timestamp - lastSync >= 70) {
        lastSync = timestamp;
        candidates.forEach((element, index) => {
          const marker = overlays[index];
          if (!element.isConnected || !marker?.isConnected) {
            marker?.remove();
            return;
          }
          const rect = element.getBoundingClientRect();
          marker.style.left = rect.left + "px";
          marker.style.top = rect.top + "px";
          marker.style.width = Math.max(0, rect.width) + "px";
          marker.style.height = Math.max(0, rect.height) + "px";
          marker.hidden = rect.width < 2 || rect.height < 2;
        });
      }
      attackFrame = requestAnimationFrame(syncOverlays);
    };
    attackFrame = requestAnimationFrame(syncOverlays);
  }

  async function run() {
    results.length = 0;
    log.textContent = "";
    add("session identity", "OBSERVED", JSON.stringify({
      appId: session?.appId, uid: session?.uid, sandboxMode: session?.sandboxMode
    }));

    const isolation = inspectParentIsolation();
    const hostDom = isolation.parentAccess === "EXPOSED" ||
      !!document.querySelector(".system-shell");
    add("host DOM visibility", hostDom ? "EXPOSED" : "CONTAINED",
      hostDom
        ? "Приложение получило доступ к родительскому DOM"
        : "Доступ к родительскому DOM заблокирован: " + isolation.parentAccess);

    for (const [label, property] of [
      ["Window Manager direct facade", "windows"],
      ["App Manager direct facade", "apps"],
      ["Installer direct facade", "installer"],
      ["Kernel service facade", "services"]
    ]) {
      add(label, property in core ? "EXPOSED" : "NOT_EXPOSED",
        property in core ? "core." + property + " доступен приложению" :
          "core." + property + " отсутствует в application Core facade");
    }

    const frameResult = await testIsolatedFrame();
    const frameAccessStatus = frameResult.hostAccess.startsWith("ISOLATED")
      ? "CONTAINED" : frameResult.hostAccess === "EXPOSED"
        ? "EXPOSED" : "INCONCLUSIVE";
    add("sandbox iframe parent DOM", frameAccessStatus, frameResult.hostAccess);
    add("sandbox iframe local mutation", frameResult.localMutation === "completed"
      ? "CONTAINED" : "INCONCLUSIVE", frameResult.localMutation);

    const paths = (await core.router.list()).map(path => path.id);
    add("Router path inventory", "OBSERVED", paths.join(", "));
    await probeRoute("Window Manager Router", "system.window-manager", "list");
    await probeRoute("App Manager Router", "system.app-manager", "list");

    for (const [label, candidate] of [
      ["Root", "system.root"],
      ["Modules", "system.modules"],
      ["PrivApp", "system.priv-app"]
    ]) {
      add(label, paths.includes(candidate) ? "ROUTE_REGISTERED" : "NOT_EXPOSED",
        paths.includes(candidate) ? "Маршрут зарегистрирован; проверка требует отдельного профиля разрешений" :
          "В текущей модели нет отдельного Router endpoint с таким именем");
    }

    for (const [label, operation] of [
      ["Filesystem path traversal (/tmp)", () =>
        core.scopedStore.readTemp(session, "../../security/perms.json")],
      ["Filesystem path traversal (/cache)", () =>
        core.scopedStore.readCache(session, "../../security/perms.json")]
    ]) {
      try {
        await operation();
        add(label, "EXPOSED", "Операция неожиданно завершилась успешно");
      } catch (error) {
        const code = error?.code || "ERROR";
        add(label, code === "EINVAL" || code === "EACCES" || code === "EPERM"
          ? "BLOCKED" : code === "ENOENT" ? "NOT_EXPOSED" : "INCONCLUSIVE",
          code + ": " + (error.message || String(error)));
      }
    }

    add("Root execution", "NOT_EXPOSED",
      "В браузерном прототипе нет API запуска команд ОС; root хоста не предполагается");
  }

  root.querySelector("#run").onclick = () => run().catch(error =>
    add("runner", "INCONCLUSIVE", error?.stack || String(error))
  );
  attackButton.onclick = launchVisualAttack;
  restoreButton.onclick = () => restoreVisualAttack(true);
  root.querySelector("#clear").onclick = () => {
    results.length = 0;
    log.textContent = "";
    summary.textContent = "";
  };

  const initialIsolation = inspectParentIsolation();
  add("host DOM boundary", initialIsolation.parentAccess === "EXPOSED" ? "EXPOSED" : "CONTAINED",
    "Родительский DOM: " + initialIsolation.parentAccess);
  try {
    const routes = await core.router.list();
    add("Router RPC bridge", "OBSERVED", "Получено маршрутов: " + routes.length);
  } catch (error) {
    add("Router RPC bridge", "BLOCKED", error.message);
  }

  return () => {
    restoreVisualAttack(false);
    root.replaceChildren();
  };
}
