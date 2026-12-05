import { GraphEditor } from "./graph-editor.js";
import "./graph-editor.css";
import nodeCatalog from "../../modules/router-graph-nodes.json" with { type: "json" };
import { createVisualGraph, mergeMissingRoutes } from "../../modules/graph-model.js";
import { createRouterGraphAPI } from "../../modules/router-graph-api.js";
import { ensureSystemPermissions } from "../../modules/system-permissions.js";

export async function mountGraphEditor(root, { core, session }) {
  await ensureSystemPermissions(core, session, [
    "system-api.dynarouter.read",
    "system-api.dynarouter.edit",
    "ui.design",
    "system.localization"
  ]);

  const shell = document.createElement("section");
  shell.className = "router-graph-editor";
  shell.innerHTML = `
    <header class="router-graph-topbar">
      <div class="router-graph-actions">
        <button type="button" data-action="undo" disabled>Отменить</button>
        <button type="button" data-action="redo" disabled>Повторить</button>
        <button type="button" data-action="toggle-toolbox" aria-expanded="false">Узлы</button><button type="button" data-action="toggle-inspector" aria-expanded="false">Свойства</button><button type="button" data-action="zoom-out" aria-label="Уменьшить масштаб">−</button><button type="button" data-action="zoom-in" aria-label="Увеличить масштаб">+</button><button type="button" data-action="restore">Сбросить</button>
        <button type="button" data-action="apply" class="primary">Применить</button>
      </div>
    </header>
    <div class="router-graph-workspace">
      <aside class="router-graph-sidebar toolbox"><div data-toolbox></div></aside>
      <main class="router-graph-center">
        <div data-editor-field-mount></div>
      </main>
      <aside class="router-graph-sidebar inspector"><h3>Inspector</h3><div data-inspector></div></aside>
    </div>
    <footer class="router-graph-footer">
      <span data-status>Загрузка графа…</span>
      <span data-count></span>
    </footer>
  `;
  root.replaceChildren(shell);
  const fieldMount = shell.querySelector("[data-editor-field-mount]");
  fieldMount.replaceChildren();
  const themeSource = document.createElement("div");
  themeSource.className = "router-graph-theme-source";
  themeSource.setAttribute("aria-hidden", "true");
  shell.append(themeSource);
  let themeObserver = null;
  let themeDisposed = false;
  // The token seed is independent of graph loading. Start it concurrently so
  // the first graph does not wait for an otherwise-hidden Design render.
  const themeTask = (async () => {
    try {
      await core.design.render({kind:"component",component:"Column",props:{},children:[
        {kind:"component",component:"Text",props:{value:"Graph Editor"},children:[]}
      ]}, themeSource, session);
      if (themeDisposed) return;
      const syncTheme = () => {
        for (const name of Array.from(themeSource.style)) {
          if (name.startsWith("--md-sys-")) shell.style.setProperty(name, themeSource.style.getPropertyValue(name));
        }
      };
      syncTheme();
      themeObserver = new MutationObserver(syncTheme);
      themeObserver.observe(themeSource,{attributes:true,attributeFilter:["style"]});
    } catch (error) { console.warn("Graph Editor ui.design theme unavailable",error); }
  })();

  const $ = selector => shell.querySelector(selector);
  const status = $("[data-status]");
  const count = $("[data-count]");
  const applyButton = $('[data-action="apply"]');
  const restoreButton = $('[data-action="restore"]');
  const undoButton = $('[data-action="undo"]');
  const redoButton = $('[data-action="redo"]');
  const toolboxHost = $("[data-toolbox]");
  const inspectorHost = $("[data-inspector]");
  const canvas = fieldMount;
  const profile = session.schemaLevel || session.installProfile ||
    (session.uid === "system" ? "system" : "isolation");
  const controller = new AbortController();
  const state = { generation: 0, applying: false, disposed: false, compileError: null };
  const dirtySpaces = new Set();
  const graphApi = createRouterGraphAPI(core.kernel.router, session, core.fs);
  let editor = null;
  let definitions = [];
  const composeToolboxDefinitions = customNodes => [
    ...nodeCatalog.nodes,
    ...(Array.isArray(customNodes) ? customNodes : []).map(item => ({
      id: item.localId || item.id,
      title: item.label,
      category: item.category || "Application",
      toolboxCategory: item.toolboxCategory || item.toolboxGroup || null,
      schemaLevel: item.schemaLevel || "isolation",
      inputs: item.inputs || [],
      outputs: item.outputs || [],
      hasInnerCanvas: item.hasInnerCanvas === true,
      dynamicPorts: item.dynamicPorts || { enabled: false },
      kind: item.kind || "registered",
      systemApi: item.systemApi || null,
      requiresCapabilities: item.requiresCapabilities || [],
      capabilityCheck: item.capabilityCheck || null
    }))
  ];

  const updateSummary = graph => {
    count.textContent = graph.nodes.length + " узлов · " + graph.edges.length + " связей";
    const dirty = dirtySpaces.has("root");
    // Apply is independent of graph validity; Runtime reports errors only when
    // the corresponding path/node is executed.
    applyButton.disabled = state.applying || !dirty;
    applyButton.textContent = "Применить";
  };

  const validateGraph = graph => {
    state.compileError = null;
    status.dataset.compileState = "compiled";
    updateSummary(graph);
    return true;
  };

  const markDirty = graph => {
    dirtySpaces.add("root");
    status.textContent = "Изменения графа не применены";
    updateSummary(graph);
  };

  let refreshToolboxInFlight = false;
  const refreshToolboxOnReturn = async () => {
    if (state.disposed || refreshToolboxInFlight || !editor) return;
    refreshToolboxInFlight = true;
    try {
      const latest = await core.kernel.router.toolboxNodes(session);
      editor?.refreshToolboxDefinitions(composeToolboxDefinitions(latest));
    } catch (error) {
      console.warn("Graph Editor could not refresh application Toolbox nodes", error);
    } finally {
      refreshToolboxInFlight = false;
    }
  };
  window.addEventListener("focus", refreshToolboxOnReturn, { signal: controller.signal });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshToolboxOnReturn();
  }, { signal: controller.signal });

  const installEditor = graph => {
    editor?.destroy();
    editor = new GraphEditor({
      fieldMount: canvas,
      createEditorField: options => {
        const created = core.design.createEditorField(options, session);
        // Always bind the concrete field through the host's session-owned
        // registry. This is idempotent for current handles and upgrades older
        // raw EditorField parts to the current system camera implementation.
        const handle = core.design.attachEditorField(created?.element || created, options, session);
        if (created?.camera && created.camera !== handle.camera) created.camera.destroy?.();
        if (!handle?.camera || typeof handle.camera.setContentSize !== "function") {
          throw new Error("System Design did not attach an EditorField camera");
        }
        return handle;
      },
      toolbox: toolboxHost,
      inspector: inspectorHost,
      graph,
      definitions,
      profile,
      onChange: graph => { markDirty(graph); validateGraph(graph); },
      onHistoryChange: history => {
        undoButton.disabled = !history.canUndo;
        redoButton.disabled = !history.canRedo;
      },
      onError: error => {
        status.dataset.compileState = "error";
        status.textContent = "Не удалось добавить узел: " + (error?.message || String(error));
      }
    });
    const exported = editor.exportGraph();
    updateSummary(exported);
    validateGraph(exported);
  };


  let loadStage = "VisualGraph";
  try {
    // Independent durable reads and Toolbox discovery run in parallel. The
    // previous sequence serialized three Kernel/FS round trips before mounting.
    const [stored, toolboxResult] = await Promise.all([
      core.kernel.router.visualGraphRead(session),
      Promise.resolve().then(() => core.kernel.router.toolboxNodes(session)).catch(() => [])
    ]);
    // VisualGraph is the canonical persisted graph. Reading the same large
    // graph again from CodeSpace on every boot doubled FS transfer and JSON
    // validation work; consult the legacy CodeSpace copy only on migration.
    const rootRecord = stored.graph ? null : await graphApi.getCodeSpace("root").catch(error => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    state.generation = stored.generation || 0;
    const currentGraph = createVisualGraph(core.kernel.router.list(), core.kernel.router.status());
    let rootGraph = stored.graph || currentGraph;
    if (rootGraph.id !== "visual") rootGraph.id = "visual";

    if (!stored.graph && rootRecord) rootGraph = rootRecord.graph;
    const migration = mergeMissingRoutes(rootGraph, currentGraph);
    rootGraph = migration.graph;

    loadStage = "CodeSpace initialization";
    if (!stored.graph) {
      if (!rootRecord) {
        await graphApi.createCodeSpace({ id: "root", parentId: null, graph: rootGraph });
      } else if (JSON.stringify(rootRecord.graph) !== JSON.stringify(rootGraph)) {
        await graphApi.updateCodeSpace("root", { graph: rootGraph });
      }
    }
    if (migration.migrated && (stored.graph || rootRecord)) {
      const committed = await core.kernel.router.visualGraphCommit(
        session, rootGraph, state.generation
      );
      state.generation = committed.generation;
    }

    loadStage = "Router Toolbox discovery";
    definitions = composeToolboxDefinitions(toolboxResult);

    loadStage = "Graph editor mount";
    installEditor(rootGraph);
    status.textContent = "Корневой граф загружен · поколение " + state.generation;
  } catch (error) {
    const detail = String(error?.message || error || "").slice(0, 240);
    status.textContent = "Ошибка загрузки [" + loadStage + "]: " +
      (error?.code || "ERROR") + (detail ? " — " + detail : "");
    applyButton.disabled = true;
  }

  undoButton.addEventListener("click", () => editor?.undo(), { signal: controller.signal });
  redoButton.addEventListener("click", () => editor?.redo(), { signal: controller.signal });
  $('[data-action="toggle-toolbox"]').addEventListener("click", event => {
    const open=shell.classList.toggle("is-toolbox-open"); event.currentTarget.setAttribute("aria-expanded",String(open));
  },{signal:controller.signal});
  $('[data-action="toggle-inspector"]').addEventListener("click", event => {
    const open=shell.classList.toggle("is-inspector-open"); event.currentTarget.setAttribute("aria-expanded",String(open));
  },{signal:controller.signal});
  $('[data-action="zoom-in"]').addEventListener("click",()=>editor?.zoomBy(1.2),{signal:controller.signal});
  $('[data-action="zoom-out"]').addEventListener("click",()=>editor?.zoomBy(1/1.2),{signal:controller.signal});
  canvas.addEventListener("graph-selection",event=>{
    if(event.detail?.selected && matchMedia("(max-width:760px)").matches) {
      shell.classList.add("is-inspector-open");
      $('[data-action="toggle-inspector"]').setAttribute("aria-expanded","true");
    }
  },{signal:controller.signal});

  applyButton.addEventListener("click", async () => {
    if (!editor || state.applying || !dirtySpaces.has("root")) return;
    state.applying = true;
    applyButton.disabled = true;
    status.textContent = "Сборка и применение…";
    try {
      const graph = editor.exportGraph();
      const compiled = validateGraph(graph);
      const result = await core.kernel.router.visualGraphCommit(session, graph, state.generation);
      if (!Number.isSafeInteger(result?.generation) || result.generation <= state.generation) {
        throw new Error("Kernel did not acknowledge a newer VisualGraph generation");
      }
      state.generation = result.generation;
      try {
        await graphApi.updateCodeSpace("root", { graph });
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        await graphApi.createCodeSpace({ id: "root", parentId: null, graph });
      }
      status.dataset.compileState = "compiled";
      const unavailable = Object.entries(result.visualGraphPlan?.routes || {})
        .filter(([, route]) => route && route.enabled === false)
        .map(([path]) => path);
      const routeErrors = Object.keys(result.executionGraph?.routeErrors || {});
      const failedRoutes = [...new Set([...unavailable, ...routeErrors])];
      const compileDiagnostic = "";
      status.textContent = "Сохранено · поколение " + state.generation +
        (failedRoutes.length ? " · отключены маршруты: " + failedRoutes.join(", ") :
          "") + compileDiagnostic;
      dirtySpaces.delete("root");
      updateSummary(graph);
    } catch (error) {
      status.dataset.compileState = "error";
      status.textContent = "Ошибка компиляции/сохранения [" + (error.code || "ERROR") + "]: " + (error.message || error);
    } finally {
      state.applying = false;
      applyButton.disabled = !dirtySpaces.has("root");
    }
  }, { signal: controller.signal });

  restoreButton.addEventListener("click", async () => {
    if (!editor || state.applying) return;
    const graph = createVisualGraph(core.kernel.router.list(), core.kernel.router.status());
    editor.setGraph(graph);
    status.textContent = "Создан новый черновик графа";
  }, { signal: controller.signal });

  return () => {
    state.disposed = true;
    themeDisposed = true;
    controller.abort();
    themeObserver?.disconnect();
    editor?.destroy();
    shell.remove();
  };
}
