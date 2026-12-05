const SVG_NS = "http://www.w3.org/2000/svg";
const ALLOWED_SVG_ELEMENTS = new Set([
  "svg", "g", "path", "circle", "rect", "ellipse", "line", "polyline", "polygon"
]);
const ALLOWED_SVG_ATTRIBUTES = new Set([
  "viewBox", "width", "height", "d", "cx", "cy", "r", "rx", "ry", "x", "y",
  "x1", "x2", "y1", "y2", "points", "fill", "stroke", "stroke-width",
  "stroke-linecap", "stroke-linejoin", "fill-rule", "clip-rule", "opacity", "transform"
]);
const APP_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function cleanSvg(source, documentRef) {
  if (typeof source !== "string" || source.length > 256 * 1024 || typeof DOMParser !== "function") return null;
  let parsed;
  try { parsed = new DOMParser().parseFromString(source, "image/svg+xml"); }
  catch { return null; }
  const sourceRoot = parsed.documentElement;
  if (!sourceRoot || sourceRoot.localName !== "svg" ||
      parsed.querySelector("parsererror") || sourceRoot.namespaceURI !== SVG_NS) return null;

  const clone = sourceNode => {
    if (sourceNode.nodeType !== 1 || sourceNode.namespaceURI !== SVG_NS ||
        !ALLOWED_SVG_ELEMENTS.has(sourceNode.localName)) return null;
    const target = documentRef.createElementNS(SVG_NS, sourceNode.localName);
    for (const attribute of [...sourceNode.attributes]) {
      const name = attribute.name;
      const value = attribute.value;
      if (!ALLOWED_SVG_ATTRIBUTES.has(name) || /url\s*\(|javascript:|https?:|data:/i.test(value)) continue;
      if (value.length > 12000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) continue;
      target.setAttribute(name, value);
    }
    for (const child of [...sourceNode.children]) {
      const safe = clone(child);
      if (safe) target.append(safe);
    }
    return target;
  };

  const svg = clone(sourceRoot);
  if (!svg) return null;
  svg.setAttribute("viewBox", svg.getAttribute("viewBox") || "0 0 48 48");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  return svg;
}

function makeSystemIcon(documentRef, definition) {
  if (!definition || typeof definition !== "object") return null;
  const svg = documentRef.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 48 48");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const data of Array.isArray(definition.paths) ? definition.paths.slice(0, 24) : []) {
    if (typeof data !== "string" || data.length > 3000 || !/^[MmLlHhVvCcSsQqTtAaZz0-9eE+.,\-\s]+$/.test(data)) continue;
    const path = documentRef.createElementNS(SVG_NS, "path");
    path.setAttribute("d", data);
    svg.append(path);
  }
  for (const [cx, cy, radius] of Array.isArray(definition.circles) ? definition.circles.slice(0, 16) : []) {
    if (![cx, cy, radius].every(Number.isFinite)) continue;
    const circle = documentRef.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", String(cx)); circle.setAttribute("cy", String(cy)); circle.setAttribute("r", String(radius));
    svg.append(circle);
  }
  return svg;
}

function stableColor(value) {
  let hash = 2166136261;
  for (const char of String(value)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return Math.abs(hash >>> 0) % 360;
}

function initials(name, id) {
  const parts = String(name || id).trim().split(/[\s._-]+/).filter(Boolean);
  const value = parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2);
  return value.toLocaleUpperCase().slice(0, 2);
}

function makeFallbackIcon(documentRef, app) {
  const icon = documentRef.createElement("span");
  icon.className = "desktop-provider-monogram";
  icon.textContent = initials(app.name, app.id);
  icon.style.setProperty("--desktop-icon-hue", String(stableColor(app.id)));
  return icon;
}

function createPositionMap(apps, storedPositions) {
  const ids = new Set(apps.map(app => app.id));
  const positions = new Map();
  const occupied = new Set();
  for (const item of Array.isArray(storedPositions) ? storedPositions : []) {
    if (!item || !ids.has(item.appId) || !Number.isSafeInteger(item.position) ||
        item.position < 0 || item.position > 4095 || positions.has(item.appId) || occupied.has(item.position)) continue;
    positions.set(item.appId, item.position);
    occupied.add(item.position);
  }
  let next = 0;
  for (const app of apps) {
    if (positions.has(app.id)) continue;
    while (occupied.has(next)) next++;
    positions.set(app.id, next);
    occupied.add(next++);
  }
  return positions;
}

export async function mountDesktopProvider(root, desktop, { variant = "grid" } = {}) {
  if (!root?.ownerDocument || !desktop || typeof desktop.listApps !== "function" ||
      typeof desktop.launch !== "function" || typeof desktop.getLayout !== "function" ||
      typeof desktop.saveLayout !== "function") {
    throw new TypeError("Desktop provider requires the restricted Desktop Host API");
  }
  const documentRef = root.ownerDocument;
  const compact = variant === "compact";
  const shell = documentRef.createElement("div");
  shell.className = "desktop-provider desktop-provider-" + (compact ? "compact" : "grid");
  shell.setAttribute("role", "application");
  shell.setAttribute("aria-label", compact ? "Компактный рабочий стол" : "Рабочий стол");
  const icons = documentRef.createElement("div");
  icons.className = "desktop-provider-icons";
  icons.dataset.variant = compact ? "compact" : "grid";
  shell.append(icons);
  root.replaceChildren(shell);

  let disposed = false;
  let busy = false;
  let apps = [];
  let positions = new Map();
  let moving = null;
  let suppressClick = null;
  let saveRevision = 0;
  let saveQueue = Promise.resolve();
  let layoutLoaded = false;
  let unsubscribeApps = () => {};
  const activeDismissers = new Set();
  const safeSvgIcons = new Map();

  function layoutMetrics() {
    const style = documentRef.defaultView?.getComputedStyle?.(icons);
    const tracks = String(style?.gridTemplateColumns || "").trim().split(/\s+/).filter(Boolean);
    const cellWidth = Number.parseFloat(tracks[0]) || (compact ? 148 : 104);
    const cellHeight = Number.parseFloat(style?.gridAutoRows) || (compact ? 66 : 112);
    const gapX = Number.parseFloat(style?.columnGap) || (compact ? 8 : 10);
    const gapY = Number.parseFloat(style?.rowGap) || (compact ? 7 : 8);
    const paddingLeft = Number.parseFloat(style?.paddingLeft) || (compact ? 18 : 22);
    const paddingTop = Number.parseFloat(style?.paddingTop) || (compact ? 18 : 22);
    const width = Math.max(1, icons.clientWidth);
    const columns = tracks.length || Math.max(1, Math.floor(
      (width - paddingLeft - (Number.parseFloat(style?.paddingRight) || paddingLeft) + gapX) /
      (cellWidth + gapX)
    ));
    return { cellWidth, cellHeight, gapX, gapY, paddingLeft, paddingTop, columns };
  }

  function columnsForLayout() {
    return layoutMetrics().columns;
  }

  async function loadIcon(app) {
    if (safeSvgIcons.has(app.id)) return safeSvgIcons.get(app.id);
    let source = null;
    try { source = await desktop.readIcon?.(app.id); } catch { source = null; }
    const safe = typeof source === "string" ? cleanSvg(source, documentRef) : null;
    if (safe) safeSvgIcons.set(app.id, safe);
    else safeSvgIcons.set(app.id, null);
    return safe;
  }

  function iconElement(app, safeSvg) {
    const surface = documentRef.createElement("span");
    surface.className = "desktop-provider-icon-surface";
    const definition = desktop.getSystemIcon?.(app.id);
    const rendered = safeSvg || makeSystemIcon(documentRef, definition);
    if (rendered) surface.append(rendered);
    else surface.append(makeFallbackIcon(documentRef, app));
    return surface;
  }

  function updatePositions(appList) {
    const previous = positions;
    const normalized = createPositionMap(appList, [...previous].map(([appId, position]) => ({ appId, position })));
    positions = normalized;
    return normalized.size !== previous.size || [...normalized].some(([id, value]) => previous.get(id) !== value);
  }

  function persistLayout() {
    if (disposed) return Promise.resolve();
    const revision = ++saveRevision;
    const payload = [...positions].map(([appId, position]) => ({ appId, position }))
      .sort((a, b) => a.position - b.position);
    const write = async () => {
      if (disposed) return;
      try {
        await desktop.saveLayout(payload);
        if (revision === saveRevision) shell.dataset.saved = "true";
      } catch (error) {
        if (revision === saveRevision) shell.dataset.saved = "false";
        desktop.reportError?.(error);
      }
    };
    saveQueue = saveQueue.catch(() => {}).then(write);
    return saveQueue;
  }

  function renderItems() {
    if (disposed) return;
    icons.replaceChildren();
    const columns = columnsForLayout();
    for (const app of apps) {
      const button = documentRef.createElement("button");
      button.type = "button";
      button.className = "desktop-provider-icon";
      button.dataset.appId = app.id;
      button.title = app.name + "\n" + app.id;
      button.setAttribute("aria-label", app.name);
      button.style.gridColumn = String((positions.get(app.id) % columns) + 1);
      button.style.gridRow = String(Math.floor(positions.get(app.id) / columns) + 1);
      button.append(iconElement(app, safeSvgIcons.get(app.id)));
      const label = documentRef.createElement("span");
      label.className = "desktop-provider-label";
      label.textContent = app.name;
      button.append(label);
      button.addEventListener("click", () => {
        if (suppressClick === app.id) { suppressClick = null; return; }
        void desktop.launch(app.id).catch(error => desktop.reportError?.(error));
      });
      button.addEventListener("contextmenu", event => {
        event.preventDefault();
        showContextMenu(app, event.clientX, event.clientY);
      });
      button.addEventListener("pointerdown", event => beginMove(event, app, button));
      icons.append(button);
    }
    shell.dataset.appCount = String(apps.length);
  }

  function showContextMenu(app, x, y) {
    shell.querySelector(".desktop-provider-context")?.remove();
    const menu = documentRef.createElement("div");
    menu.className = "desktop-provider-context";
    menu.style.left = Math.max(8, Math.min(x - shell.getBoundingClientRect().left, shell.clientWidth - 180)) + "px";
    menu.style.top = Math.max(8, Math.min(y - shell.getBoundingClientRect().top, shell.clientHeight - 54)) + "px";
    const open = documentRef.createElement("button");
    open.type = "button"; open.textContent = desktop.t?.("open") || "Открыть";
    open.addEventListener("click", () => { menu.remove(); void desktop.launch(app.id).catch(error => desktop.reportError?.(error)); });
    menu.append(open); shell.append(menu);
    const dismiss = event => {
      if (event && menu.contains(event.target)) return;
      menu.remove();
      documentRef.removeEventListener("pointerdown", dismiss, true);
      activeDismissers.delete(dismiss);
    };
    activeDismissers.add(dismiss);
    documentRef.addEventListener("pointerdown", dismiss, true);
  }

  function beginMove(event, app, button) {
    if (event.button !== 0 || moving) return;
    moving = {
      appId: app.id, button, pointerId: event.pointerId,
      startX: event.clientX, startY: event.clientY,
      startPosition: positions.get(app.id), moved: false,
      offsetX: 0, offsetY: 0
    };
    try { button.setPointerCapture(event.pointerId); } catch {}
  }

  function movePointer(event) {
    if (!moving || moving.pointerId !== event.pointerId) return;
    const dx = event.clientX - moving.startX;
    const dy = event.clientY - moving.startY;
    if (!moving.moved && Math.hypot(dx, dy) < 7) return;
    moving.moved = true;
    moving.button.classList.add("is-dragging");
    moving.button.style.transform = `translate(${dx}px, ${dy}px) scale(1.04)`;
    event.preventDefault();
  }

  async function finishMove(event) {
    if (!moving || moving.pointerId !== event.pointerId) return;
    const current = moving;
    moving = null;
    current.button.classList.remove("is-dragging");
    current.button.style.transform = "";
    if (!current.moved) return;
    suppressClick = current.appId;
    const rect = icons.getBoundingClientRect();
    const metrics = layoutMetrics();
    const x = event.clientX - rect.left - metrics.paddingLeft;
    const y = event.clientY - rect.top - metrics.paddingTop;
    const column = Math.max(0, Math.min(metrics.columns - 1,
      Math.floor((x + metrics.gapX / 2) / (metrics.cellWidth + metrics.gapX))));
    const row = Math.max(0,
      Math.floor((y + metrics.gapY / 2) / (metrics.cellHeight + metrics.gapY)));
    const targetPosition = Math.min(4095, row * metrics.columns + column);
    const displaced = [...positions].find(([appId, position]) => appId !== current.appId && position === targetPosition);
    positions.set(current.appId, targetPosition);
    if (displaced) positions.set(displaced[0], current.startPosition);
    renderItems();
    await persistLayout();
  }

  function cancelMove(event) {
    if (!moving || moving.pointerId !== event.pointerId) return;
    moving.button.classList.remove("is-dragging");
    moving.button.style.transform = "";
    moving = null;
  }

  icons.addEventListener("pointermove", movePointer);
  icons.addEventListener("pointerup", event => { void finishMove(event); });
  icons.addEventListener("pointercancel", cancelMove);

  let refreshRequested = false;
  async function refresh() {
    if (disposed) return;
    if (busy) { refreshRequested = true; return; }
    busy = true;
    refreshRequested = false;
    try {
      const [appsResult, layoutResult] = await Promise.allSettled([
        desktop.listApps(),
        layoutLoaded ? Promise.resolve(null) : desktop.getLayout()
      ]);
      if (disposed) return;
      if (appsResult.status === "fulfilled" && Array.isArray(appsResult.value)) {
        apps = appsResult.value.filter(app => app && APP_ID.test(app.id) && app.desktop !== false)
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      } else {
        apps = [];
        desktop.reportError?.(appsResult.reason || new Error("Desktop application inventory is unavailable"));
      }
      let layout = null;
      if (layoutResult.status === "fulfilled") {
        layout = layoutResult.value;
      } else {
        layout = { iconPositions: [] };
        desktop.reportError?.(layoutResult.reason || new Error("Desktop layout storage is unavailable"));
      }
      const firstLayoutLoad = !layoutLoaded;
      let positionsChanged = false;
      if (firstLayoutLoad) {
        const initial = Array.isArray(layout?.iconPositions) ? layout.iconPositions : [];
        positions = createPositionMap(apps, initial);
        layoutLoaded = true;
        positionsChanged = positions.size !== initial.length ||
          apps.some(app => !initial.some(item => item?.appId === app.id));
      } else {
        positionsChanged = updatePositions(apps);
      }
      for (const app of apps) await loadIcon(app);
      if (disposed) return;
      renderItems();
      if (positionsChanged) await persistLayout();
    } finally {
      busy = false;
      if (refreshRequested && !disposed) queueMicrotask(() => {
        void refresh().catch(error => desktop.reportError?.(error));
      });
    }
  }

  const unsubscribe = desktop.subscribeApps?.(() => { void refresh().catch(error => desktop.reportError?.(error)); });
  if (typeof unsubscribe === "function") unsubscribeApps = unsubscribe;
  await refresh();
  return () => {
    disposed = true;
    saveRevision++;
    unsubscribeApps();
    for (const dismiss of [...activeDismissers]) dismiss();
    icons.removeEventListener("pointermove", movePointer);
    icons.removeEventListener("pointercancel", cancelMove);
    icons.replaceChildren();
    shell.remove();
  };
}
