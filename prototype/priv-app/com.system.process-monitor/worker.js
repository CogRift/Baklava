/**
 * Resource Monitor application model.
 *
 * Inventory access is mediated by the trusted window host. Filtering, sorting,
 * process tree construction, detail projection, history and VDOM generation
 * live in this Dedicated Worker. The renderer never receives application code.
 */
const MAX_HISTORY = 30;
const ALLOWED_SORTS = new Set(["tree", "cpu", "memory", "age", "name"]);

function text(value) {
  return { text: String(value ?? "") };
}

function el(tag, attrs = {}, children = [], options = {}) {
  return {
    tag,
    ...(options.key ? { key: options.key } : {}),
    ...(Object.keys(attrs).length ? { attrs } : {}),
    ...(options.on ? { on: options.on } : {}),
    children
  };
}

function fmtBytes(value) {
  let number = Number(value);
  if (!Number.isFinite(number) || number < 0) return "0 B";
  if (number < 1024) return Math.round(number) + " B";
  const units = ["KiB", "MiB", "GiB", "TiB"];
  number /= 1024;
  let unit = 0;
  while (number >= 1024 && unit < units.length - 1) {
    number /= 1024;
    unit += 1;
  }
  return number.toFixed(number >= 100 ? 0 : 1) + " " + units[unit];
}

function fmtPercent(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number).toFixed(1) + "%" : "0.0%";
}

function fmtDuration(value) {
  const seconds = Math.max(0, Number(value) || 0) / 1000;
  if (seconds < 60) return seconds.toFixed(1) + " s";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m " + Math.floor(seconds % 60) + "s";
  return Math.floor(seconds / 3600) + "h " + Math.floor((seconds % 3600) / 60) + "m";
}

function fmtCount(value) {
  return (Number(value) || 0).toLocaleString("ru-RU");
}

function runtimeInfo(process) {
  const execution = process.execution || {};
  if (execution.context === "dedicated-worker") {
    return { short: "Dedicated Worker", detail: "Отдельный Worker execution context", worker: true };
  }
  if (execution.context === "sandboxed-iframe") {
    return { short: "Sandbox iframe", detail: "Изолированный iframe на общем renderer thread", worker: false };
  }
  if (execution.context === "kernel-host") {
    return { short: "Kernel host", detail: "Доверенный системный контекст", worker: false };
  }
  return { short: "Shared renderer", detail: "Выполняется на общем renderer thread", worker: false };
}

function metricCard(title, value, foot, key) {
  return el("article", { class: "rm-card" }, [
    el("div", { class: "rm-kicker" }, [text(title)]),
    el("div", { class: "rm-value" }, [text(value)]),
    el("div", { class: "rm-foot" }, [text(foot)])
  ], { key });
}

function chartNode(samples, metric, key) {
  const values = samples.map(sample => Math.max(0, Number(sample?.[metric]) || 0));
  const maximum = metric === "cpu" ? Math.max(100, ...values) : Math.max(1024, ...values);
  const points = values.map((value, index) => {
    const x = values.length < 2 ? 300 : index / (values.length - 1) * 300;
    const y = 88 - Math.min(1, value / maximum) * 72;
    return x.toFixed(1) + "," + y.toFixed(1);
  }).join(" ");
  const stroke = metric === "cpu" ? "#78b8f5" : "#8ed8ac";
  return el("section", { class: "rm-chart-card" }, [
    el("div", { class: "rm-kicker" }, [text(metric === "cpu" ? "CPU · JS · история 30 с" : "Managed Heap · история 30 с")]),
    el("svg", { class: "rm-chart", viewBox: "0 0 300 100", width: "300", height: "100", role: "img", "aria-label": metric === "cpu" ? "История CPU" : "История Heap" }, [
      el("line", { x1: "0", y1: "25", x2: "300", y2: "25", stroke: "#343b47", strokeWidth: "1" }),
      el("line", { x1: "0", y1: "52", x2: "300", y2: "52", stroke: "#343b47", strokeWidth: "1" }),
      el("line", { x1: "0", y1: "79", x2: "300", y2: "79", stroke: "#343b47", strokeWidth: "1" }),
      ...(points ? [el("polyline", { points, fill: "none", stroke, strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round" })] : [])
    ])
  ], { key });
}

function orderedProcesses(processes, filter, sort) {
  const normalized = filter.trim().toLocaleLowerCase();
  const rows = processes.filter(process => !normalized ||
    [process.name, process.appId, process.processId, process.uid]
      .some(value => String(value || "").toLocaleLowerCase().includes(normalized)));
  if (sort !== "tree") {
    rows.sort((a, b) => sort === "memory"
      ? (Number(b.memory?.usedBytes) || 0) - (Number(a.memory?.usedBytes) || 0)
      : sort === "age" ? (Number(b.ageMs) || 0) - (Number(a.ageMs) || 0)
      : sort === "name" ? String(a.name || a.appId).localeCompare(String(b.name || b.appId))
      : (Number(b.cpu?.usagePercent) || 0) - (Number(a.cpu?.usagePercent) || 0));
    return rows.map(process => ({ process, depth: 0 }));
  }

  const included = new Set(rows.map(process => process.processId));
  const byParent = new Map();
  const roots = [];
  for (const process of rows) {
    const parentId = included.has(process.parentProcessId) ? process.parentProcessId : null;
    if (!parentId) roots.push(process);
    else {
      const children = byParent.get(parentId) || [];
      children.push(process);
      byParent.set(parentId, children);
    }
  }
  const visited = new Set();
  const ordered = [];
  const visit = (process, depth) => {
    if (visited.has(process.processId)) return;
    visited.add(process.processId);
    ordered.push({ process, depth });
    const children = byParent.get(process.processId) || [];
    children.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
    for (const child of children) visit(child, depth + 1);
  };
  roots.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  for (const process of roots) visit(process, 0);
  for (const process of rows) visit(process, 0);
  return ordered;
}

function renderProcessRow(item, selected) {
  const process = item.process;
  const runtime = runtimeInfo(process);
  const cpu = Math.max(0, Math.min(100, Number(process.cpu?.usagePercent) || 0));
  return el("tr", {
    class: process.processId === selected ? "rm-row rm-row--selected" : "rm-row",
    "aria-selected": process.processId === selected ? "true" : "false",
    "data-value": process.processId
  }, [
    el("td", { class: "rm-app", "data-depth": String(Math.min(item.depth, 8)) }, [
      text((item.depth ? "↳ " : "") + (process.name || process.appId || "Process"))
    ]),
    el("td", { class: "rm-pid", title: process.processId }, [text(process.processId)]),
    el("td", { class: runtime.worker ? "rm-runtime rm-runtime--worker" : "rm-runtime rm-runtime--shared" }, [text(runtime.short)]),
    el("td", {}, [
      text(fmtPercent(cpu)),
      el("svg", { class: "rm-meter", viewBox: "0 0 62 5", width: "62", height: "5", role: "img", "aria-label": "CPU load" }, [
        el("line", { x1: "0", y1: "2.5", x2: "62", y2: "2.5", stroke: "#303541", strokeWidth: "5", strokeLinecap: "round" }),
        el("line", { x1: "0", y1: "2.5", x2: String((cpu / 100) * 62), y2: "2.5", stroke: "#73b7f4", strokeWidth: "5", strokeLinecap: "round" })
      ])
    ]),
    el("td", {}, [text(fmtBytes(process.heap?.usedBytes))]),
    el("td", {}, [text(fmtBytes(process.memory?.usedBytes))]),
    el("td", {}, [text(fmtBytes(process.renderMemory?.usedBytes))]),
    el("td", {}, [text(fmtDuration(process.ageMs))])
  ], { key: process.processId, on: { click: "select-process" } });
}

function detailCell(label, value, key) {
  return el("div", { class: "rm-detail-cell" }, [
    el("div", { class: "rm-detail-label" }, [text(label)]),
    el("div", { class: "rm-detail-value" }, [text(value)])
  ], { key });
}

function renderTree(state) {
  const { processes, history, selected, filter, sort, error, total, truncated, updatedAt } = state;
  const roots = processes.filter(process => !process.parentProcessId);
  const aggregate = key => roots.reduce((sum, process) =>
    sum + (Number(process[key]?.treeUsedBytes) || Number(process[key]?.usedBytes) || 0), 0);
  const limit = key => roots.reduce((sum, process) => sum + (Number(process[key]?.limitBytes) || 0), 0);
  const aggregateCpu = processes.reduce((sum, process) => sum + (Number(process.cpu?.usagePercent) || 0), 0);
  const selectedProcess = processes.find(process => process.processId === selected) || null;
  const selectedHistory = selectedProcess ? (history.get(selectedProcess.processId) || []) : [];
  const visible = orderedProcesses(processes, filter, sort);
  const runtime = selectedProcess ? runtimeInfo(selectedProcess) : null;
  const cpu = selectedProcess?.cpu || {};
  const heap = selectedProcess?.heap || {};
  const memory = selectedProcess?.memory || {};
  const renderMemory = selectedProcess?.renderMemory || {};
  const errorText = error ? String(error.code || "EIO") + ": " + String(error.message || "Ошибка инвентаризации") : "";
  const sortOptions = [
    ["tree", "Дерево процессов"], ["cpu", "CPU ↓"], ["memory", "Memory quota ↓"],
    ["age", "Возраст ↓"], ["name", "Имя ↑"]
  ];

  const rows = visible.length
    ? visible.map(item => renderProcessRow(item, selected))
    : [el("tr", {}, [
        el("td", { class: "rm-empty", colSpan: "8" }, [
          text(processes.length ? "Нет совпадений" : (error ? "Нет данных" : "Нет процессов"))
        ])
      ], { key: "empty" })];

  const details = selectedProcess ? [
    detailCell("CPU · JS · 1 с", fmtPercent(cpu.usagePercent) + " · бюджет " + fmtPercent(cpu.budgetPercent) +
      " · " + (Number(cpu.windowUsedMs) || 0).toFixed(1) + " / " + (Number(cpu.windowLimitMs) || 0) + " ms", "cpu"),
    detailCell("Активные задачи", (Number(cpu.activeCalls) || 0) + " сейчас · " +
      (Number(cpu.treeActiveCalls) || 0) + " в дереве · " + (Number(cpu.inFlightMs) || 0).toFixed(1) + " ms elapsed", "active"),
    detailCell("Managed Heap / лимит", fmtBytes(heap.usedBytes) + " / " + fmtBytes(heap.limitBytes) +
      " · пик " + fmtBytes(heap.peakBytes) + " · " + (Number(heap.allocationCount) || 0) + " alloc", "heap"),
    detailCell("Memory quota / лимит", fmtBytes(memory.usedBytes) + " / " + fmtBytes(memory.limitBytes), "memory"),
    detailCell("RenderObject / лимит", fmtBytes(renderMemory.usedBytes) + " / " + fmtBytes(renderMemory.limitBytes), "render"),
    detailCell("Дочерние процессы", (Number(selectedProcess.childProcessCount) || 0) +
      " · depth " + (Number(selectedProcess.depth) || 0), "children"),
    detailCell("Сбои", String(Number(selectedProcess.failureCount) || 0), "failures"),
    detailCell("Граница исполнения", runtime.short + " · " + runtime.detail, "runtime"),
    detailCell("Последняя ошибка", selectedProcess.lastError
      ? String(selectedProcess.lastError.code || "EIO") + ": " + String(selectedProcess.lastError.message || "ошибка")
      : "Нет зарегистрированных ошибок", "last-error")
  ] : [el("div", { class: "rm-empty" }, [text("Выберите процесс в таблице")], { key: "empty-details" })];

  return el("main", { class: "resource-monitor" }, [
    el("header", { class: "rm-top" }, [
      el("div", {}, [
        el("div", { class: "rm-heading" }, [text("Диспетчер ресурсов")]),
        el("div", { class: "rm-subtitle" }, [text("Процессы · Worker runtime · Kernel quotas")])
      ]),
      el("div", { class: error ? "rm-state rm-state--error" : "rm-state", role: "status", "aria-live": "polite" }, [
        el("span", { class: "rm-dot" }),
        text(error ? "Нет связи" : "Подключено")
      ])
    ]),
    ...(error ? [el("div", { class: "rm-alert", role: "alert" }, [text(errorText)])] : []),
    el("section", { class: "rm-metrics" }, [
      metricCard("Процессы", truncated ? processes.length + "+" : fmtCount(total ?? processes.length), "в инвентаре", "count"),
      metricCard("CPU · JS", fmtPercent(aggregateCpu), "агрегированное использование · logical cores", "cpu"),
      metricCard("Managed Heap", fmtBytes(aggregate("heap")), "лимит " + fmtBytes(limit("heap")), "heap"),
      metricCard("Memory quota", fmtBytes(aggregate("memory")), "лимит " + fmtBytes(limit("memory")), "memory"),
      metricCard("RenderObject", fmtBytes(aggregate("renderMemory")), "лимит " + fmtBytes(limit("renderMemory")), "render")
    ]),
    el("section", { class: "rm-panel" }, [
      el("header", { class: "rm-panel-head" }, [
        el("div", { class: "rm-panel-title" }, [text("Инвентарь процессов")]),
        el("div", { class: "rm-controls" }, [
          el("input", {
            class: "rm-search", type: "search", value: filter,
            placeholder: "Поиск процесса", "aria-label": "Поиск процесса"
          }, [], { key: "search", on: { input: "filter-processes" } }),
          el("select", { class: "rm-sort", "aria-label": "Сортировка" },
            sortOptions.map(([value, label]) => el("option", {
              value, selected: value === sort
            }, [text(label)], { key: value })),
            { key: "sort", on: { change: "sort-processes" } }),
          el("button", { class: "rm-refresh", type: "button" }, [text("Обновить")],
            { key: "refresh", on: { click: "refresh" } })
        ])
      ]),
      el("div", { class: "rm-table-wrap" }, [
        el("table", { class: "rm-table" }, [
          el("thead", {}, [el("tr", {}, [
            ...["Процесс", "PID", "Среда исполнения", "CPU · JS", "Managed Heap", "Memory quota", "RenderObject", "Возраст"]
              .map((label, index) => el("th", {}, [text(label)], { key: "head-" + index }))
          ])]),
          el("tbody", {}, rows)
        ])
      ])
    ]),
    el("section", { class: "rm-panel rm-details" }, [
      el("header", { class: "rm-panel-head" }, [
        el("div", { class: "rm-panel-title" }, [text(selectedProcess
          ? (selectedProcess.name || selectedProcess.appId || "Процесс") + " · " + selectedProcess.processId
          : "Процесс")]),
        el("div", { class: "rm-foot" }, [text(updatedAt || "Ожидание снимка")])
      ]),
      el("div", { class: "rm-detail-grid" }, details),
      ...(selectedProcess ? [
        chartNode(selectedHistory, "cpu", "cpu-chart"),
        chartNode(selectedHistory, "memory", "memory-chart")
      ] : [])
    ])
  ]);
}

export function createResourceMonitorWorkerModel({
  process,
  args = {},
  setIntervalFn = globalThis.setInterval,
  clearIntervalFn = globalThis.clearInterval,
  setTimeoutFn = globalThis.setTimeout,
  clearTimeoutFn = globalThis.clearTimeout,
  now = () => Date.now()
} = {}) {
  if (typeof process?.on !== "function" || typeof process?.send !== "function" ||
      typeof process?.ui?.commit !== "function" || typeof process?.ui?.onEvent !== "function" ||
      typeof setIntervalFn !== "function" || typeof clearIntervalFn !== "function" ||
      typeof setTimeoutFn !== "function" || typeof clearTimeoutFn !== "function") {
    throw new TypeError("Resource Monitor requires the Kernel process and Host Compositor APIs");
  }

  const pollIntervalMs = Number.isSafeInteger(args.pollIntervalMs)
    ? Math.max(250, Math.min(5000, args.pollIntervalMs)) : 1000;
  const pageSize = Number.isSafeInteger(args.pageSize)
    ? Math.max(1, Math.min(32, args.pageSize)) : 32;
  const historyLimit = Number.isSafeInteger(args.historySamples)
    ? Math.max(1, Math.min(120, args.historySamples)) : MAX_HISTORY;
  const maxProcesses = Number.isSafeInteger(args.maxProcesses)
    ? Math.max(32, Math.min(4096, args.maxProcesses)) : 4096;
  const requestTimeoutMs = Number.isSafeInteger(args.requestTimeoutMs)
    ? Math.max(1000, Math.min(15000, args.requestTimeoutMs)) : 5000;

  let disposed = false;
  let requestSequence = 0;
  let currentRequest = null;
  let intervalHandle = null;
  let responseTimer = null;
  let snapshotBuild = null;
  let processes = [];
  let selected = null;
  let filter = "";
  let sort = "tree";
  let total = 0;
  let truncated = false;
  let error = null;
  let updatedAt = "";
  let rendering = false;
  let renderAgain = false;
  const histories = new Map();
  const seenProcesses = new Set();
  let resolveStopped;
  const stopped = new Promise(resolve => { resolveStopped = resolve; });

  function sendError(value, requestId = currentRequest?.requestId) {
    error = {
      code: String(value?.code || "EIO").slice(0, 64),
      message: String(value?.message || value || "Process inventory failed").slice(0, 500)
    };
    if (requestId && currentRequest?.requestId === requestId) currentRequest = null;
    clearResponseTimer();
    render();
  }

  function clearResponseTimer() {
    if (responseTimer !== null) clearTimeoutFn(responseTimer);
    responseTimer = null;
  }

  function requestPage() {
    if (disposed || !currentRequest) return;
    clearResponseTimer();
    const request = currentRequest;
    process.send({
      type: "inventory-request",
      requestId: request.requestId,
      offset: request.offset,
      limit: pageSize
    });
    responseTimer = setTimeoutFn(() => {
      if (!currentRequest || currentRequest.requestId !== request.requestId) return;
      sendError(Object.assign(new Error("Kernel inventory request timed out"), {
        code: "ETIMEDOUT"
      }), request.requestId);
    }, requestTimeoutMs);
  }

  function requestSnapshot() {
    if (disposed || currentRequest) return false;
    currentRequest = {
      requestId: "resource-monitor-" + (++requestSequence),
      offset: 0
    };
    snapshotBuild = {
      requestId: currentRequest.requestId,
      total: 0,
      nextOffset: 0,
      processes: [],
      truncated: false
    };
    seenProcesses.clear();
    requestPage();
    return true;
  }

  function applySnapshot(result) {
    processes = result.processes;
    total = result.total;
    truncated = result.truncated;
    error = null;
    updatedAt = new Date(now()).toLocaleTimeString("ru-RU");
    if (!processes.some(item => item.processId === selected)) {
      selected = processes.find(item => item.appId !== "kernel")?.processId ||
        processes[0]?.processId || null;
    }
    for (const processId of histories.keys()) {
      if (!seenProcesses.has(processId)) histories.delete(processId);
    }
    render();
  }

  function handleInventoryResponse(event) {
    if (disposed) return;
    const message = event?.detail?.value;
    if (!message || message.type !== "inventory-response" ||
        !currentRequest || message.requestId !== currentRequest.requestId) return;

    clearResponseTimer();
    if (message.error) {
      sendError(message.error, currentRequest.requestId);
      return;
    }

    const page = message.page;
    if (!page || !Array.isArray(page.processes) ||
        !Number.isSafeInteger(page.offset) || page.offset !== currentRequest.offset ||
        !Number.isSafeInteger(page.total) || page.total < 0 ||
        !(page.nextOffset === null || page.nextOffset === undefined ||
          (Number.isSafeInteger(page.nextOffset) && page.nextOffset > page.offset))) {
      sendError(Object.assign(new Error("Malformed Kernel process inventory page"), {
        code: "EPROTO"
      }), currentRequest.requestId);
      return;
    }
    if (page.processes.length > pageSize || page.processes.some(item =>
      !item || typeof item.processId !== "string" || !item.processId)) {
      sendError(Object.assign(new Error("Kernel process inventory contains invalid records"), {
        code: "EPROTO"
      }), currentRequest.requestId);
      return;
    }

    for (const item of page.processes) {
      seenProcesses.add(item.processId);
      const samples = histories.get(item.processId) || [];
      samples.push({
        cpu: Number(item.cpu?.usagePercent) || 0,
        memory: Number(item.heap?.usedBytes) || 0
      });
      if (samples.length > historyLimit) samples.splice(0, samples.length - historyLimit);
      histories.set(item.processId, samples);
    }

    snapshotBuild.processes.push(...page.processes);
    snapshotBuild.total = page.total;
    snapshotBuild.truncated ||= page.truncated === true;
    const reachedProcessCap = page.offset + page.processes.length >= maxProcesses &&
      page.offset + page.processes.length < page.total;
    const complete = page.nextOffset === null || page.nextOffset === undefined ||
      page.offset + page.processes.length >= page.total || reachedProcessCap;
    if (complete) {
      const result = {
        total: snapshotBuild.total,
        processes: snapshotBuild.processes,
        truncated: snapshotBuild.truncated || reachedProcessCap ||
          snapshotBuild.processes.length < snapshotBuild.total
      };
      snapshotBuild = null;
      currentRequest = null;
      applySnapshot(result);
    } else {
      if (page.nextOffset !== page.offset + page.processes.length) {
        sendError(Object.assign(new Error("Kernel inventory page sequence contains a gap"), {
          code: "EPROTO"
        }), currentRequest.requestId);
        return;
      }
      currentRequest.offset = page.nextOffset;
      requestPage();
    }
  }

  function render() {
    if (disposed) return;
    if (rendering) {
      renderAgain = true;
      return;
    }
    rendering = true;
    const tree = renderTree({
      processes, history: histories, selected, filter, sort, error,
      total, truncated, updatedAt
    });
    Promise.resolve(process.ui.commit(tree)).catch(commitError => {
      error = {
        code: String(commitError?.code || "ECOMPOSITOR"),
        message: String(commitError?.message || "Host Compositor rejected the surface")
      };
    }).finally(() => {
      rendering = false;
      if (renderAgain && !disposed) {
        renderAgain = false;
        render();
      }
    });
  }

  function handleCompositorEvent(event) {
    if (disposed || !event || event.protocol !== "baklava.compositor.v1") return;
    const value = event.payload?.value;
    switch (event.action) {
      case "filter-processes":
        filter = typeof value === "string" ? value.slice(0, 128) : "";
        {
          const visible = orderedProcesses(processes, filter, sort);
          if (!visible.some(item => item.process.processId === selected)) {
            selected = visible[0]?.process.processId || null;
          }
        }
        render();
        break;
      case "sort-processes":
        if (ALLOWED_SORTS.has(value)) {
          sort = value;
          const visible = orderedProcesses(processes, filter, sort);
          if (!visible.some(item => item.process.processId === selected)) {
            selected = visible[0]?.process.processId || null;
          }
          render();
        }
        break;
      case "select-process":
        if (typeof value === "string" && processes.some(item => item.processId === value)) {
          selected = value;
          render();
        }
        break;
      case "refresh":
        requestSnapshot();
        break;
      default:
        break;
    }
  }

  const removeInventoryListener = process.on("message", handleInventoryResponse);
  const removeCompositorListener = process.ui.onEvent(handleCompositorEvent);
  const stop = () => {
    if (disposed) return false;
    disposed = true;
    if (intervalHandle !== null) clearIntervalFn(intervalHandle);
    intervalHandle = null;
    clearResponseTimer();
    currentRequest = null;
    snapshotBuild = null;
    removeInventoryListener?.();
    removeCompositorListener?.();
    resolveStopped();
    return true;
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  intervalHandle = setIntervalFn(requestSnapshot, pollIntervalMs);
  render();
  requestSnapshot();

  return Object.freeze({
    stopped,
    stop,
    requestSnapshot,
    get inFlight() { return currentRequest !== null; },
    get trackedProcessCount() { return histories.size; },
    get revision() { return process.ui.revision; }
  });
}

export async function runResourceMonitorWorker({ process, args = {} } = {}) {
  const model = createResourceMonitorWorkerModel({ process, args });
  await model.stopped;
}
