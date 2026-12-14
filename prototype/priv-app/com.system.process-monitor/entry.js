import { ensureSystemPermissions } from "../../modules/system-permissions.js";
import { createHostCompositor, HOST_COMPOSITOR_PROTOCOL } from "../../modules/dom/host-compositor.js";

const STYLE = `
.resource-monitor{display:grid;gap:14px;padding:18px;min-height:100%;box-sizing:border-box;color:var(--md-sys-color-on-surface,#e8eaf0);background:var(--md-sys-color-surface,#111318);font:13px/1.45 system-ui,sans-serif}
.rm-top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.rm-heading{font-size:21px;font-weight:680;letter-spacing:-.035em}.rm-subtitle{color:#929aaa;font-size:11px;margin-top:3px}
.rm-state{display:flex;gap:8px;align-items:center;color:#91d6ad}.rm-dot{width:7px;height:7px;border-radius:50%;background:#64d99b;box-shadow:0 0 12px #64d99b66}.rm-state--error{color:#ffaaa6}.rm-state--error .rm-dot{background:#ff7777;box-shadow:0 0 12px #ff777766}
.rm-alert{padding:10px 12px;border:1px solid #713f43;border-radius:10px;background:#321f23;color:#ffc1bd;overflow-wrap:anywhere;font-size:12px}
.rm-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px}.rm-card,.rm-panel,.rm-chart-card{background:#1b1e25;border:1px solid #343944;border-radius:13px;min-width:0}.rm-card{padding:13px}.rm-kicker{color:#9ba3b4;font-size:10px;text-transform:uppercase;letter-spacing:.07em}.rm-value{font-size:22px;font-weight:650;font-variant-numeric:tabular-nums;margin-top:3px;overflow-wrap:anywhere}.rm-foot{font-size:11px;color:#9ba3b4;margin-top:3px}
.rm-panel{overflow:hidden}.rm-panel-head{padding:13px 15px;border-bottom:1px solid #343944;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}.rm-panel-title{font-size:14px;font-weight:650}.rm-controls{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.rm-search,.rm-sort,.rm-refresh{background:#12151b;color:inherit;border:1px solid #3b414d;border-radius:8px;padding:8px 9px;min-width:0;font:inherit}.rm-search{width:min(220px,42vw)}.rm-refresh{cursor:pointer;background:#293b4d;border-color:#44617b}.rm-refresh:hover{background:#344a60}
.rm-table-wrap{overflow:auto;max-height:460px}.rm-table{width:100%;border-collapse:collapse;white-space:nowrap;font-variant-numeric:tabular-nums}.rm-table th{position:sticky;top:0;background:#1b1e25;color:#aab1bf;text-align:left;font-size:10px;letter-spacing:.06em;text-transform:uppercase;z-index:1}.rm-table th,.rm-table td{padding:10px 11px;border-bottom:1px solid #303541}.rm-row{cursor:pointer}.rm-row:hover{background:#242a34}.rm-row--selected{background:#263544}.rm-app{font-weight:600}.rm-app[data-depth="1"]{padding-inline-start:22px}.rm-app[data-depth="2"]{padding-inline-start:34px}.rm-app[data-depth="3"]{padding-inline-start:46px}.rm-app[data-depth="4"]{padding-inline-start:58px}.rm-runtime{font-size:11px;color:#b9c9dc}.rm-runtime--worker{color:#8ed8ac}.rm-runtime--shared{color:#efc77d}.rm-pid{font:10px ui-monospace,SFMono-Regular,Consolas,monospace;color:#929aaa;max-width:180px;overflow:hidden;text-overflow:ellipsis}.rm-meter{display:block;width:62px;height:5px}.rm-details{padding-bottom:14px}.rm-detail-grid{padding:14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:9px}.rm-detail-cell{padding:10px;background:#14171d;border-radius:9px;min-width:0}.rm-detail-label{font-size:10px;color:#929aaa;text-transform:uppercase;letter-spacing:.06em}.rm-detail-value{font-size:12px;font-weight:600;margin-top:4px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}.rm-chart-card{margin:0 14px 12px;padding:12px}.rm-chart{display:block;width:100%;height:100px;margin-top:8px}.rm-empty{padding:24px;text-align:center;color:#aab1bf}
@media(max-width:850px){.rm-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.rm-panel-head{align-items:flex-start}.rm-controls{width:100%}.rm-search{flex:1}.rm-detail-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:520px){.resource-monitor{padding:10px;gap:10px}.rm-metrics{gap:7px}.rm-card{padding:10px}.rm-value{font-size:18px}.rm-detail-grid{grid-template-columns:1fr}.rm-search{width:100%}.rm-table th,.rm-table td{padding:8px}.rm-panel-head{padding:10px}}
`;

function sendError(compositor, message) {
  const tree = {
    tag: "main",
    attrs: { class: "resource-monitor" },
    children: [
      { tag: "h2", children: [{ text: "Диспетчер ресурсов не запущен" }] },
      { tag: "p", attrs: { class: "rm-alert", role: "alert" }, children: [{
        text: String(message?.code || "EIO") + ": " + String(message?.message || message || "Ошибка запуска Worker")
      }] }
    ]
  };
  try {
    compositor.commit({
      revision: compositor.revision + 1,
      baseRevision: compositor.revision,
      tree
    });
  } catch {}
}

export async function mountResourceMonitor(root, {
  core, session, getInventory, workerEntryUrl
}) {
  await ensureSystemPermissions(core, session, ["system.processes"]);
  const documentRef = root.ownerDocument || globalThis.document;
  if (!documentRef || !core?.process?.spawn || !core?.process?.send ||
      !core?.process?.on || typeof getInventory !== "function") {
    throw new TypeError("Resource Monitor Host dependencies are incomplete");
  }

  const style = documentRef.createElement("style");
  style.dataset.systemPackage = "com.system.process-monitor";
  style.textContent = STYLE;
  documentRef.head?.append(style);

  let workerPid = null;
  let disposed = false;
  const compositor = createHostCompositor(root, {
    documentRef,
    onEvent: event => {
      if (!disposed && workerPid) {
        return core.process.send(session, workerPid, event);
      }
    }
  });

  async function sendToWorker(value) {
    if (disposed || !workerPid) return;
    try { await core.process.send(session, workerPid, value); }
    catch (error) {
      if (error?.code !== "ESTALE" && error?.code !== "ESRCH") {
        console.warn("Resource Monitor worker message failed", error);
      }
    }
  }

  async function handleWorkerMessage(event) {
    if (disposed || !workerPid || event?.detail?.processId !== workerPid) return;
    const message = event.detail.value;
    if (!message || typeof message !== "object") return;

    if (message.type === "COMPOSITOR_COMMIT" && message.protocol === HOST_COMPOSITOR_PROTOCOL) {
      try {
        const stats = compositor.commit({
          revision: message.revision,
          baseRevision: message.baseRevision,
          tree: message.tree
        });
        await sendToWorker({
          type: "COMPOSITOR_ACK",
          protocol: HOST_COMPOSITOR_PROTOCOL,
          requestId: message.requestId,
          revision: message.revision,
          stats
        });
      } catch (error) {
        await sendToWorker({
          type: "COMPOSITOR_REJECT",
          protocol: HOST_COMPOSITOR_PROTOCOL,
          requestId: message.requestId,
          revision: message.revision,
          error: {
            code: String(error?.code || "EINVAL").slice(0, 64),
            message: String(error?.message || error).slice(0, 500)
          }
        });
      }
      return;
    }

    if (message.type === "inventory-request") {
      const requestId = message.requestId;
      const offset = message.offset;
      const limit = message.limit;
      if (typeof requestId !== "string" || requestId.length > 96 ||
          !Number.isSafeInteger(offset) || offset < 0 ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 32) return;
      try {
        const page = await getInventory({ offset, limit });
        if (!page || !Array.isArray(page.processes) ||
            page.offset !== offset || !Number.isSafeInteger(page.total)) {
          throw Object.assign(new Error("Kernel вернул некорректную страницу инвентаря"), { code: "EPROTO" });
        }
        await sendToWorker({ type: "inventory-response", requestId, page });
      } catch (error) {
        await sendToWorker({
          type: "inventory-response",
          requestId,
          error: {
            code: String(error?.code || "EIO").slice(0, 64),
            message: String(error?.message || error).slice(0, 500)
          }
        });
      }
    }
  }

  // System-process RPC crosses the async Kernel boundary; await the returned
  // disposer before exposing the app's own dispose callback.
  const removeMessageListener = await core.process.on(session, "message", handleWorkerMessage);
  try {
    if (typeof workerEntryUrl !== "string" || !workerEntryUrl) {
      throw Object.assign(new Error("Подписанный пакет не содержит Dedicated Worker entry"), { code: "ENOEXEC" });
    }
    const child = await core.process.spawn(session, {
      name: "resource-monitor-ui",
      entryUrl: workerEntryUrl,
      args: {
        pollIntervalMs: 1000,
        historySamples: 30,
        pageSize: 32,
        maxProcesses: 4096,
        requestTimeoutMs: 5000
      }
    });
    workerPid = child.processId;
  } catch (error) {
    removeMessageListener?.();
    sendError(compositor, error);
    return async () => {
      disposed = true;
      compositor.dispose();
      style.remove();
    };
  }

  return async () => {
    if (disposed) return;
    disposed = true;
    removeMessageListener?.();
    const childPid = workerPid;
    workerPid = null;
    if (childPid) {
      try { await core.process.signal(session, childPid, "SIGTERM"); }
      catch (error) {
        if (error?.code !== "ESTALE" && error?.code !== "ESRCH") {
          console.warn("Resource Monitor Worker shutdown failed", error);
        }
      }
    }
    compositor.dispose();
    style.remove();
  };
}
