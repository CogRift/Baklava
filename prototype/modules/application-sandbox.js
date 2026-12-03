const MAX_ENTRY_BYTES = 1024 * 1024;
const MAX_PACKAGE_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGE_MODULES = 128;
const MAX_STYLE_BYTES = 256 * 1024;
const MAX_RPC_BYTES = 1024 * 1024;
const MAX_RPC_CALLS_PER_SECOND = 120;

const ALLOWED_APPLICATION_MODULES = new Set([
  "layout", "animation", "vdom", "cache", "router", "policy", "network", "scopedStore", "fs"
]);
import {
  APPLICATION_RPC_SCHEMAS,
  APPLICATION_RPC_SESSION_METHODS,
  validateApplicationRpcArguments
} from "./application-rpc-schema.js";

function errorRecord(error) {
  return {
    name: String(error?.name || "Error").slice(0, 80),
    message: String(error?.message || error || "Application API error").slice(0, 2000),
    code: typeof error?.code === "string" ? error.code.slice(0, 64) : "EAPP"
  };
}

function rpcAbortError(reason, fallback = "Application RPC call was cancelled") {
  const error = reason instanceof Error ? reason : new Error(fallback);
  error.name = "AbortError";
  if (typeof error.code !== "string") error.code = "ECANCELED";
  return error;
}

function resolveApiTarget(api, moduleName) {
  if (moduleName === "kernel.router") return api.kernel?.router;
  if (moduleName === "kernel.objects") return api.kernel?.objects;
  return api[moduleName];
}

export function createApplicationApiShape(api) {
  const shape = {};
  for (const [name, value] of Object.entries(api || {})) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    if (name === "kernel") {
      for (const [nestedName, nestedValue] of Object.entries(value)) {
        if (nestedValue && typeof nestedValue === "object" && !Array.isArray(nestedValue)) {
          shape["kernel." + nestedName] = Object.keys(nestedValue)
            .filter(key => typeof nestedValue[key] === "function");
        }
      }
      continue;
    }
    if (!ALLOWED_APPLICATION_MODULES.has(name)) continue;
    shape[name] = Object.keys(value).filter(key => typeof value[key] === "function");
  }
  return Object.freeze(Object.fromEntries(
    Object.entries(shape).map(([name, methods]) => [name, Object.freeze(methods)])
  ));
}

export function createApplicationRpcBroker({
  api, session, apiShape, port,
  onMessage = () => {},
  now = () => Date.now(),
  maxCallsPerSecond = MAX_RPC_CALLS_PER_SECOND,
  maxMessageBytes = MAX_RPC_BYTES
}) {
  if (!api || !session || !apiShape || !port) throw new TypeError("RPC broker dependencies are required");
  for (const [moduleName, methods] of Object.entries(apiShape)) {
    for (const methodName of methods) {
      if (!APPLICATION_RPC_SCHEMAS[moduleName + "." + methodName]) {
        throw new TypeError("Application API exposes a method without an RPC schema: " + moduleName + "." + methodName);
      }
    }
  }
  let closed = false;
  let rateWindow = now();
  let rateCount = 0;
  const activeCalls = new Map();

  const send = message => {
    if (closed) return;
    try { port.postMessage(message); }
    catch (error) {
      try { port.postMessage({ type: "RPC_FATAL", error: errorRecord(error) }); } catch {}
    }
  };

  const handle = async request => {
    if (closed || !request || request.type !== "RPC_REQUEST") return;
    const id = request.id;
    const reject = error => send({ type: "RPC_RESPONSE", id, ok: false, error: errorRecord(error) });
    if (!Number.isSafeInteger(id) || id < 1) {
      reject(Object.assign(new Error("Invalid RPC request id"), { code: "EINVAL" }));
      return;
    }
    if (activeCalls.has(id)) {
      reject(Object.assign(new Error("Duplicate active RPC request id"), { code: "EEXIST" }));
      return;
    }

    const controller = new AbortController();
    activeCalls.set(id, controller);
    const throwIfAborted = () => {
      if (controller.signal.aborted) throw rpcAbortError(controller.signal.reason);
    };
    try {
      const current = now();
      if (current - rateWindow >= 1000 || current < rateWindow) {
        rateWindow = current;
        rateCount = 0;
      }

      const moduleName = request.module;
      const methodName = request.method;
      const args = request.args;
      if (typeof moduleName !== "string" || typeof methodName !== "string" ||
          !Array.isArray(args) || args.length > 32) {
        throw Object.assign(new Error("Malformed RPC request"), { code: "EINVAL" });
      }
      if (!apiShape[moduleName]?.includes(methodName)) {
        throw Object.assign(new Error("Application API method is not exposed"), { code: "EACCES" });
      }
      validateApplicationRpcArguments(moduleName, methodName, args);
      const encoded = JSON.stringify(args);
      if (encoded.length > maxMessageBytes) {
        throw Object.assign(new Error("Application RPC payload exceeds the limit"), { code: "EFBIG" });
      }
      throwIfAborted();
      rateCount += 1;
      if (rateCount > maxCallsPerSecond) {
        throw Object.assign(new Error("Application RPC rate limit exceeded"), { code: "EBUSY" });
      }
      const target = resolveApiTarget(api, moduleName);
      const method = target?.[methodName];
      if (typeof method !== "function") {
        throw Object.assign(new Error("Application API method is unavailable"), { code: "ENOSYS" });
      }
      const key = moduleName + "." + methodName;
      const needsSession = APPLICATION_RPC_SESSION_METHODS.has(key);
      const invokeArgs = needsSession ? [session, ...args] : [...args];
      // The cancellation signal is supervisor-owned and never crosses structured-clone IPC.
      if (key === "network.request") invokeArgs.push({ signal: controller.signal });
      const result = await method.apply(target, invokeArgs);
      throwIfAborted();
      send({ type: "RPC_RESPONSE", id, ok: true, value: result });
    } catch (error) {
      reject(error);
    } finally {
      if (activeCalls.get(id) === controller) activeCalls.delete(id);
    }
  };

  port.onmessage = event => {
    const message = event.data;
    if (message?.type === "RPC_CANCEL") {
      if (Number.isSafeInteger(message.id) && message.id > 0) {
        activeCalls.get(message.id)?.abort(rpcAbortError());
      }
      return;
    }
    if (message?.type !== "RPC_REQUEST") {
      onMessage(message);
      return;
    }
    void handle(message);
  };
  port.start?.();

  return () => {
    if (closed) return;
    closed = true;
    const reason = Object.assign(new Error("Application RPC broker was closed"), { code: "ESTALE" });
    for (const controller of activeCalls.values()) controller.abort(reason);
    activeCalls.clear();
    port.onmessage = null;
    port.close?.();
  };
}

function sandboxDocument(styles = "", themeVariables = "") {
  const safeStyles = String(styles).replace(/<\/style/gi, "<\\/style");
  const safeTheme = String(themeVariables).replace(/[{}]/g, "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob: 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'">
<style>:root{${safeTheme}}</style>
<style>${safeStyles}</style>
<style>
html,body{width:100%;height:100%;margin:0;overflow:auto;background:var(--md-sys-color-surface,#121318);color:var(--md-sys-color-on-surface,#e8eaf0);color-scheme:dark}
body{box-sizing:border-box}
#baklava-app-root{min-height:100%;width:100%;box-sizing:border-box}
</style>
</head>
<body>
<div id="baklava-app-root"></div>
<script>
let activePort=null;
let moduleUrls=[];
let importMapElement=null;
let appDisposer=null;
const pending=new Map();
let nextRequestId=0;
let disposed=false;
function fail(error){
  const value={name:String(error?.name||"Error"),message:String(error?.message||error||"Application error"),code:String(error?.code||"EAPP")};
  try{activePort?.postMessage({type:"APP_ERROR",error:value})}catch{}
}
function abortError(reason){
  const error=reason instanceof Error?reason:new Error("Application RPC call was cancelled");
  error.name="AbortError";
  if(typeof error.code!=="string")error.code="ECANCELED";
  return error;
}
function cleanupPending(call){
  call.signal?.removeEventListener("abort",call.onAbort);
}
function rejectPending(error){
  for(const call of pending.values()){cleanupPending(call);call.reject(error)}
  pending.clear();
}
function rpc(moduleName,methodName,args,signal=null){
  if(disposed||!activePort)return Promise.reject(Object.assign(new Error("Application session is closed"),{code:"ESTALE"}));
  if(signal?.aborted)return Promise.reject(abortError(signal.reason));
  const id=++nextRequestId;
  return new Promise((resolve,reject)=>{
    const call={resolve,reject,signal,onAbort:null};
    call.onAbort=()=>{
      if(pending.get(id)!==call)return;
      pending.delete(id);
      cleanupPending(call);
      try{activePort?.postMessage({type:"RPC_CANCEL",id})}catch{}
      reject(abortError(signal?.reason));
    };
    pending.set(id,call);
    signal?.addEventListener("abort",call.onAbort,{once:true});
    if(signal?.aborted){call.onAbort();return}
    try{activePort.postMessage({type:"RPC_REQUEST",id,module:moduleName,method:methodName,args})}
    catch(error){pending.delete(id);cleanupPending(call);reject(error)}
  });
}
function extractCallSignal(args){
  const values=args.slice();
  const last=values[values.length-1];
  const signal=last&&typeof last==="object"&&!Array.isArray(last)?last.signal:null;
  if(!signal||typeof signal.aborted!=="boolean"||
      typeof signal.addEventListener!=="function"||typeof signal.removeEventListener!=="function"){
    return {args:values,signal:null};
  }
  const clean={...last};
  delete clean.signal;
  values[values.length-1]=clean;
  return {args:values,signal};
}
function makeApi(shape,session,version){
  const api={version:String(version||"")};
  for(const [moduleName,methods] of Object.entries(shape)){
    api[moduleName]=Object.freeze(Object.fromEntries(methods.map(methodName=>[
      methodName,(...args)=>{
        if(args[0]===session)args=args.slice(1);
        const call=extractCallSignal(args);
        return rpc(moduleName,methodName,call.args,call.signal);
      }
    ])));
  }
  if(api["kernel.router"]||api["kernel.objects"]){
    api.kernel=Object.freeze({
      router:api["kernel.router"]||Object.freeze({}),
      objects:api["kernel.objects"]||Object.freeze({})
    });
    delete api["kernel.router"];delete api["kernel.objects"];
  }
  return Object.freeze(api);
}
window.addEventListener("message",async event=>{
  if(event.source!==parent||event.data?.type!=="BAKLAVA_SANDBOX_BOOT"||!event.ports?.[0]||activePort)return;
  const payload=event.data.payload||{};
  activePort=event.ports[0];
  activePort.onmessage=messageEvent=>{
    const message=messageEvent.data;
    if(message?.type==="RPC_FATAL"){
      rejectPending(Object.assign(new Error(message.error?.message||"Application API transport failed"),{code:message.error?.code||"EIO"}));
      return;
    }
    if(message?.type==="RPC_RESPONSE"){
      const pendingCall=pending.get(message.id);
      if(!pendingCall)return;
      pending.delete(message.id);
      cleanupPending(pendingCall);
      if(message.ok)pendingCall.resolve(message.value);
      else pendingCall.reject(Object.assign(new Error(message.error?.message||"Application API error"),{
        name:message.error?.name||"Error",code:message.error?.code||"EAPP"
      }));
      return;
    }
    if(message?.type==="DISPOSE"){
      disposed=true;
      try{appDisposer?.()}catch(error){fail(error)}
      rejectPending(Object.assign(new Error("Application session closed"),{code:"ESTALE"}));
      for(const url of moduleUrls)URL.revokeObjectURL(url);
      moduleUrls=[];
      importMapElement?.remove();
      try{activePort.postMessage({type:"DISPOSED"})}catch{}
      activePort.close();
    }
  };
  activePort.start?.();
  window.addEventListener("error",event=>fail(event.error||event.message));
  window.addEventListener("unhandledrejection",event=>fail(event.reason));
  try{
    const session=Object.freeze({
      appId:String(payload.session?.appId||""),
      uid:String(payload.session?.uid||""),
      sandboxMode:String(payload.session?.sandboxMode||"standard")
    });
    const core=makeApi(payload.apiShape||{},session,payload.apiVersion||"");
    const modules=payload.modules||{};
    const importMap={imports:{}};
    for(const [path,source] of Object.entries(modules)){
      const alias="@baklava/app/"+path;
      const url=URL.createObjectURL(new Blob([String(source)],{type:"text/javascript"}));
      moduleUrls.push(url);
      importMap.imports[alias]=url;
    }
    importMapElement=document.createElement("script");
    importMapElement.type="importmap";
    importMapElement.textContent=JSON.stringify(importMap);
    document.head.append(importMapElement);
    const entryUrl=importMap.imports["@baklava/app/"+payload.entry];
    if(!entryUrl)throw new Error("Application entry module is missing from package");
    const appModule=await import(entryUrl);
    const mount=appModule.mount||appModule.default?.mount||appModule.default;
    if(typeof mount!=="function")throw new TypeError("Application entry must export mount(root, { core, session })");
    const result=await mount(document.getElementById("baklava-app-root"),{
      core,session,windowId:String(payload.windowId||"")
    });
    if(typeof result==="function")appDisposer=result;
    activePort.postMessage({type:"MOUNTED"});
  }catch(error){fail(error)}
},{once:false});
</script>
</body>
</html>`;
}

function resolvePackageImport(importer, specifier, modules) {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    throw Object.assign(new Error("Only relative imports inside the .bap code directory are allowed"), {
      code: "EUNSUPPORTED"
    });
  }
  if (specifier.includes("?") || specifier.includes("#") || specifier.includes("\\")) {
    throw Object.assign(new Error("Query, fragment and backslash module paths are not supported"), {
      code: "EINVAL"
    });
  }
  const parts = importer.split("/");
  parts.pop();
  for (const segment of specifier.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (parts.length <= 1) throw Object.assign(new Error("Module import escapes the package code directory"), { code: "EACCES" });
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  let target = parts.join("/");
  if (!target.endsWith(".js")) {
    if (modules[target + ".js"] !== undefined) target += ".js";
    else if (modules[target + "/index.js"] !== undefined) target += "/index.js";
  }
  if (modules[target] === undefined) {
    throw Object.assign(new Error("Imported application module is missing: " + target), { code: "ENOENT" });
  }
  return target;
}

export function prepareSandboxModules(modules, entry) {
  if (!modules || typeof modules !== "object" || Array.isArray(modules)) {
    throw Object.assign(new Error("Application package modules are missing"), { code: "EINVAL" });
  }
  const paths = Object.keys(modules);
  if (!paths.length || paths.length > MAX_PACKAGE_MODULES) {
    throw Object.assign(new Error("Application package must contain 1–128 JavaScript modules"), { code: "EFBIG" });
  }
  if (typeof entry !== "string" || !/^code\/[a-zA-Z0-9._/-]+\.js$/.test(entry) ||
      entry.includes("..") || entry.includes("//") || modules[entry] === undefined) {
    throw Object.assign(new Error("Application entry path is invalid or missing"), { code: "EINVAL" });
  }
  let totalBytes = 0;
  const sourceMap = {};
  for (const path of paths) {
    if (!/^code\/[a-zA-Z0-9._/-]+\.js$/.test(path) || path.includes("..") || path.includes("//")) {
      throw Object.assign(new Error("Invalid application module path: " + path), { code: "EINVAL" });
    }
    const source = String(modules[path] ?? "");
    const size = new TextEncoder().encode(source).byteLength;
    if (size > MAX_ENTRY_BYTES) throw Object.assign(new Error("Application module exceeds 1 MiB: " + path), { code: "EFBIG" });
    totalBytes += size;
    sourceMap[path] = source;
  }
  if (totalBytes > MAX_PACKAGE_BYTES) {
    throw Object.assign(new Error("Application JavaScript package exceeds 4 MiB"), { code: "EFBIG" });
  }

  const prepared = {};
  const importPattern = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])([^"']+)\2/g;
  for (const [path, source] of Object.entries(sourceMap)) {
    prepared[path] = source.replace(importPattern, (match, prefix, quote, specifier) => {
      const target = resolvePackageImport(path, specifier, sourceMap);
      return prefix + quote + "@baklava/app/" + target + quote;
    });
  }
  return Object.freeze(prepared);
}

function collectThemeVariables(root, documentRef) {
  const view = documentRef.defaultView;
  if (!view?.getComputedStyle || !root) return "";
  const computed = view.getComputedStyle(root);
  const values = [];
  for (let index = 0; index < computed.length; index += 1) {
    const name = computed.item(index);
    if (!name.startsWith("--md-sys-color-") && name !== "--text-color") continue;
    const value = computed.getPropertyValue(name).trim().replace(/[{};]/g, "").slice(0, 256);
    if (value) values.push(name + ":" + value);
  }
  return values.join(";");
}

export async function mountSandboxedApplication({
  root, api, session, modules, entry, styles = "", apiShape,
  windowId = "", onError = () => {}, documentRef = globalThis.document,
  timeoutMs = 15000
}) {
  if (!root || !documentRef || !api || !session) throw new TypeError("Sandbox mount dependencies are required");
  const packageModules = prepareSandboxModules(modules, entry);
  const css = String(styles ?? "");
  if (new TextEncoder().encode(css).byteLength > MAX_STYLE_BYTES) {
    throw Object.assign(new Error("Application stylesheet exceeds 256 KiB"), { code: "EFBIG" });
  }
  const frame = documentRef.createElement("iframe");
  frame.className = "baklava-app-sandbox";
  frame.title = "Isolated application surface";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("loading", "eager");
  frame.srcdoc = sandboxDocument(css, collectThemeVariables(root, documentRef));
  frame.dataset.sandboxState = "created";

  const channel = new MessageChannel();
  let settled = false;
  let handleControlMessage = () => {};
  const closeBroker = createApplicationRpcBroker({
    api, session, apiShape, port: channel.port1,
    onMessage: message => handleControlMessage(message)
  });
  let disposed = false;
  let timeout = null;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (timeout) clearTimeout(timeout);
    try { channel.port1.postMessage({ type: "DISPOSE" }); } catch {}
    closeBroker();
    try { channel.port2.close(); } catch {}
    frame.remove();
  };

  return await new Promise((resolve, reject) => {
    const finishError = error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    handleControlMessage = message => {
      if (message?.type === "MOUNTED") {
        frame.dataset.sandboxState = "mounted";
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        resolve(cleanup);
      } else if (message?.type === "APP_ERROR") {
        frame.dataset.sandboxState = "failed";
        const error = Object.assign(new Error(message.error?.message || "Sandboxed application failed"), {
          name: message.error?.name || "Error",
          code: message.error?.code || "EAPP"
        });
        if (!settled) finishError(error);
        else onError(error);
      }
    };
    timeout = setTimeout(() => finishError(Object.assign(
      new Error("Sandboxed application did not finish mounting before timeout"),
      { code: "ETIMEDOUT" }
    )), timeoutMs);
    frame.addEventListener("load", () => {
      frame.dataset.sandboxState = "loaded";
      if (disposed) return;
      frame.contentWindow.postMessage({
        type: "BAKLAVA_SANDBOX_BOOT",
        payload: {
          modules: packageModules,
          entry,
          apiVersion: api.version,
          apiShape,
          session: {
            appId: session.appId,
            uid: session.uid,
            sandboxMode: session.sandboxMode
          },
          windowId
        }
      }, "*", [channel.port2]);
      frame.dataset.sandboxState = "boot-sent";
    }, { once: true });
    root.replaceChildren(frame);
  });
}
