import { ensureSystemPermissions } from "../../modules/system-permissions.js";
import {
  Button, Card, CodeBlock, Column, Divider, Row, SegmentedControl,
  Text, TextField, TopAppBar
} from "../../modules/semantic-components.js";

const ROOT_CAPABILITY = "system-api.root.console";
const MAX_SOURCE_BYTES = 64 * 1024;
const SANDBOX_TIMEOUT_MS = 8000;

export const SANDBOX_WORKER_SOURCE = [
  '"use strict";',
  'self.onmessage = async function(event) {',
  '  const source = String(event.data && event.data.source || "");',
  '  const resultPort = event.data && event.data.resultPort;',
  '  if (!resultPort) return;',
  '  const logs = [];',
  '  const capture = method => (...values) => {',
  '    logs.push(method.toUpperCase() + ": " + values.map(value => {',
  '      if (typeof value === "string") return value;',
  '      try { return JSON.stringify(value, (_key, item) => typeof item === "bigint" ? String(item) + "n" : item); }',
  '      catch { try { return String(value); } catch { return "[unprintable]"; } }',
  '    }).join(" "));',
  '  };',
  '  const sandboxConsole = Object.freeze({ log: capture("log"), info: capture("info"), warn: capture("warn"), error: capture("error"), debug: capture("debug"), table: capture("table") });',
  '  try {',
  '    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;',
  '    const run = new AsyncFunction("console", "self", "\\\"use strict\\\";\\n" + source);',
  '    const value = await run(sandboxConsole, self);',
  '    let rendered;',
  '    if (value === undefined) rendered = "undefined";',
  '    else if (typeof value === "string") rendered = value;',
  '    else {',
  '      try { rendered = JSON.stringify(value, (_key, item) => typeof item === "bigint" ? String(item) + "n" : item, 2); }',
  '      catch { rendered = String(value); }',
  '      if (rendered === undefined) rendered = String(value);',
  '    }',
  '    resultPort.postMessage({ ok: true, output: logs.concat(rendered).join("\\n").slice(0, 65536) });',
  '  } catch (error) {',
  '    resultPort.postMessage({ ok: false, output: logs.concat(error && (error.stack || error.message) || String(error)).join("\\n").slice(0, 65536) });',
  '  }',
  '};'
].join("\n");

export const ROOT_CONSOLE_SANDBOX_DOCUMENT =
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:; connect-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; object-src 'none'; frame-src 'none'; child-src 'none'; form-action 'none'; base-uri 'none'\">" +
  '<meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script>' +
  '"use strict";let channel=null;const workerSource=' + JSON.stringify(SANDBOX_WORKER_SOURCE) + ';' +
  'window.addEventListener("message",function(event){' +
  'if(event.source!==parent||event.data?.type!=="ROOT_CONSOLE_INIT"||!event.ports?.[0]||channel)return;' +
  'channel=event.ports[0];channel.onmessage=function(messageEvent){if(messageEvent.data?.type!=="RUN")return;' +
  'let workerUrl=null,worker=null,finished=false,closeResultPort=null;const finish=function(result){if(finished)return;finished=true;clearTimeout(timer);try{worker?.terminate()}catch{}try{closeResultPort?.()}catch{}if(workerUrl)URL.revokeObjectURL(workerUrl);try{channel.postMessage(result)}catch{}};' +
  'const timer=setTimeout(function(){finish({ok:false,timedOut:true,output:"Sandbox Worker exceeded the 8000 ms execution limit and was terminated."})},8000);' +
  'try{const resultChannel=new MessageChannel();closeResultPort=()=>resultChannel.port1.close();resultChannel.port1.onmessage=function(resultEvent){finish(resultEvent.data||{ok:false,output:"Sandbox Worker returned an empty result."})};resultChannel.port1.start?.();workerUrl=URL.createObjectURL(new Blob([workerSource],{type:"text/javascript"}));worker=new Worker(workerUrl,{name:"baklava-root-console-sandbox"});' +
  'worker.onerror=function(workerEvent){workerEvent.preventDefault?.();finish({ok:false,output:"Sandbox Worker error: "+String(workerEvent.message||"unknown error")})};' +
  'worker.postMessage({source:String(messageEvent.data.source||""),resultPort:resultChannel.port2},[resultChannel.port2])' +
  '}catch(error){finish({ok:false,output:"Sandbox start failed: "+String(error?.message||error)})}' +
  '};channel.start?.();channel.postMessage({type:"READY"})},{once:true});' +
  '</script></body></html>';

function encodeSource(source) {
  return new TextEncoder().encode(String(source)).byteLength;
}

export async function executeInSandbox(source, {
  documentRef = globalThis.document,
  timeoutMs = SANDBOX_TIMEOUT_MS + 2500
} = {}) {
  if (!documentRef?.createElement || !documentRef.body) {
    throw new Error("Sandbox mode requires a browser document");
  }
  const bytes = encodeSource(source);
  if (!bytes || bytes > MAX_SOURCE_BYTES) {
    const error = new Error("Source must contain 1–65536 UTF-8 bytes");
    error.code = bytes ? "EFBIG" : "EINVAL";
    throw error;
  }

  const frame = documentRef.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("aria-hidden", "true");
  frame.title = "Isolated JavaScript execution";
  frame.tabIndex = -1;
  frame.style.cssText =
    "position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none";
  frame.srcdoc = ROOT_CONSOLE_SANDBOX_DOCUMENT;

  return await new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let port1 = null;
    let port2 = null;
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      try { port1?.close(); } catch {}
      try { port2?.close(); } catch {}
      frame.remove();
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(value);
    };

    timer = setTimeout(() => finish(Object.assign(
      new Error("Sandbox frame did not respond before timeout"),
      { code: "ETIMEDOUT" }
    )), timeoutMs);

    frame.addEventListener("load", () => {
      try {
        const channel = new MessageChannel();
        port1 = channel.port1;
        port2 = channel.port2;
        port1.onmessage = event => {
          if (event.data?.type === "READY") {
            port1.postMessage({ type: "RUN", source: String(source) });
            return;
          }
          if (typeof event.data?.output === "string") {
            finish(null, {
              ok: event.data.ok === true,
              timedOut: event.data.timedOut === true,
              output: event.data.output
            });
          }
        };
        port1.start?.();
        frame.contentWindow.postMessage({ type: "ROOT_CONSOLE_INIT" }, "*", [port2]);
        port2 = null;
      } catch (error) {
        finish(error);
      }
    }, { once: true });
    documentRef.body.append(frame);
  });
}

function buildTree(state) {
  const rootSelected = state.mode === "root";
  return Column([
    TopAppBar({ title: "Root Console" }),
    Card({
      title: "Режим выполнения",
    }, [
      SegmentedControl({
        fieldKey: "console-mode",
        value: state.mode,
        disabled: state.busy || state.modeChanging,
        options: [
          { value: "sandbox", label: "Песочница" },
          { value: "root", label: "Root" }
        ]
      }),
      Text({ value: state.modeStatus, tone: "muted", size: "small" })
    ]),
    Card({
      title: "JavaScript",
    }, [
      TextField({
        label: "Исходный код",
        value: state.source,
        inputType: "textarea",
        fieldKey: "root-console-source"
      }),
      Row([
        Button({
          label: state.busy ? "Выполняется…" : (rootSelected ? "Выполнить в Root" : "Выполнить в песочнице"),
          action: "run",
          variant: "filled",
          disabled: state.busy || state.modeChanging || !state.source.trim()
        }),
        Button({
          label: "Очистить",
          action: "clear",
          variant: "tonal",
          disabled: state.busy || !state.source
        })
      ])
    ]),
    Card({
      title: "Результат",
      subtitle: state.resultStatus || "",
      body: state.resultMeta || ""
    }, [
      CodeBlock({
        value: state.output || "",
        tone: state.resultTone
      })
    ]),
  ]);
}

export async function mountRootConsole(root, { core, session }) {
  if (!root || !core?.design || !core?.policy || !core?.rootConsole || !session) {
    throw new TypeError("Root Console requires the trusted system Core, Design API and session");
  }
  await ensureSystemPermissions(core, session, ["ui.design"]);

  const state = {
    mode: "sandbox",
    source: [
      "console.log('sandbox:', typeof document, typeof core);",
      "return { isolated: true, value: 6 * 7 };"
    ].join("\n"),
    output: "",
    resultStatus: "",
    resultMeta: "",
    resultTone: "normal",
    modeStatus: "",
    busy: false,
    modeChanging: false
  };
  let disposed = false;

  async function render() {
    if (disposed) return;
    await core.design.render(buildTree(state), root, session);
    const editor = root.querySelector('[data-graph-field="root-console-source"]');
    if (editor) {
      editor.maxLength = MAX_SOURCE_BYTES;
      editor.spellcheck = false;
      editor.autocapitalize = "off";
      editor.autocomplete = "off";
      editor.rows = 13;
      editor.classList.add("root-console-source");
    }
    root.classList.add("root-console-system-ui");
  }

  async function enterRootMode() {
    if (state.modeChanging || state.mode === "root") return;
    state.modeChanging = true;
    state.modeStatus = "Ожидание подтверждения…";
    await render();
    try {
      const result = await core.policy.ensure(session, ROOT_CAPABILITY, {}, {
        timeoutMs: 300000, pollMs: 120
      });
      if (disposed) {
        if (result?.status === "granted") await core.policy.revoke(session, ROOT_CAPABILITY);
        return;
      }
      if (result?.status !== "granted" ||
          !(await core.policy.check(session, ROOT_CAPABILITY))) {
        state.mode = "sandbox";
        state.modeStatus = "Доступ отклонён";
        state.resultTone = "error";
        state.resultStatus = "Доступ отклонён";
        state.output = "Kernel не подтвердил system-api.root.console. Код не запускался.";
        return;
      }
      state.mode = "root";
      state.modeStatus = "Root активен";
      state.resultTone = "normal";
      state.resultStatus = "Root авторизован";
    } catch (error) {
      state.mode = "sandbox";
      state.modeStatus = "Root не активирован: " + (error?.message || String(error));
      state.resultTone = "error";
      state.resultStatus = "Запрос Root завершился ошибкой";
    } finally {
      state.modeChanging = false;
      await render();
    }
  }

  async function enterSandboxMode() {
    if (state.modeChanging || state.mode === "sandbox") return;
    state.modeChanging = true;
    state.modeStatus = "Отключение Root…";
    await render();
    try {
      const granted = await core.policy.check(session, ROOT_CAPABILITY);
      if (granted) await core.policy.revoke(session, ROOT_CAPABILITY);
      state.mode = "sandbox";
      state.modeStatus = granted
        ? "Root отключён"
        : "Песочница активна";
      state.resultStatus = "Песочница активна";
      state.resultTone = "success";
    } catch (error) {
      state.mode = "sandbox";
      state.modeStatus = "Песочница включена, но отзыв Root grant не подтверждён: " +
        (error?.message || String(error));
      state.resultStatus = "Проверьте разрешение в Центре разрешений";
      state.resultTone = "error";
    } finally {
      state.modeChanging = false;
      await render();
    }
  }

  async function runCode() {
    if (disposed || state.busy || state.modeChanging) return;
    const source = state.source.trim();
    const bytes = encodeSource(source);
    if (!source || bytes > MAX_SOURCE_BYTES) {
      state.resultStatus = "Некорректный исходный код";
      state.resultTone = "error";
      state.output = bytes > MAX_SOURCE_BYTES ? "Лимит исходного кода — 64 KiB UTF-8." : "Введите код.";
      await render();
      return;
    }

    state.busy = true;
    state.output = "";
    state.resultStatus = state.mode === "root"
      ? "Выполнение в Root…"
      : "Выполнение в песочнице…";
    state.resultMeta = bytes + " bytes · " + state.mode;
    await render();

    try {
      if (state.mode === "root") {
        if (!(await core.policy.check(session, ROOT_CAPABILITY))) {
          throw Object.assign(new Error("Root grant отсутствует или был отозван"), { code: "EACCES" });
        }
        const value = await core.rootConsole.execute(session, source);
        state.output = value === undefined ? "undefined" :
          typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
        state.resultStatus = "Выполнено в Root";
        state.resultTone = "error";
      } else {
        const result = await executeInSandbox(source);
        state.output = result.output;
        state.resultStatus = result.timedOut
          ? "Песочница остановлена по тайм-ауту"
          : result.ok ? "Выполнено в песочнице" : "Ошибка в песочнице";
        state.resultTone = result.ok ? "success" : "error";
      }
    } catch (error) {
      state.output = String(error?.stack || error?.message || error);
      state.resultStatus = error?.code === "E_AUDIT_INTEGRITY" || error?.code === "EIO"
        ? "Аудит недоступен: выполнение остановлено"
        : "Ошибка выполнения";
      state.resultTone = "error";
    } finally {
      state.busy = false;
      await render();
    }
  }

  const onClick = event => {
    const segment = event.target.closest?.("[data-segment-value]");
    if (segment && root.contains(segment)) {
      if (segment.dataset.segmentValue === "root") void enterRootMode();
      else if (segment.dataset.segmentValue === "sandbox") void enterSandboxMode();
      return;
    }
    const button = event.target.closest?.("button[data-component='Button'][data-action]");
    if (!button || !root.contains(button)) return;
    if (button.dataset.action === "run") void runCode();
    else if (button.dataset.action === "clear") {
      state.source = "";
      state.output = "";
      state.resultStatus = "Ожидание команды";
      state.resultMeta = "";
      state.resultTone = "normal";
      render().catch(error => console.error("Root Console render failed", error));
    }
  };
  const onInput = event => {
    if (event.target?.matches?.('[data-graph-field="root-console-source"]')) {
      state.source = event.target.value;
    }
  };

  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  await render();

  return () => {
    disposed = true;
    root.removeEventListener("click", onClick);
    root.removeEventListener("input", onInput);
    if (state.mode === "root") {
      void core.policy.revoke(session, ROOT_CAPABILITY).catch(error =>
        console.error("Could not revoke Root Console session grant on close", error)
      );
    }
    root.replaceChildren();
  };
}
