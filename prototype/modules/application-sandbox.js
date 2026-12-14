import { APPLICATION_CAPABILITY_LOCKDOWN_SCRIPT } from "./application-capability-lockdown.js";
import { createInputApi } from "./input-api.js?v=0.1.1";
import { createUxLayoutSurface } from "./ux-layouts.js?v=0.1.3";
import { APPLICATION_API_ANIMATION_BINDER } from "./application-api.js";
const MAX_ENTRY_BYTES = 1024 * 1024;
const MAX_PACKAGE_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGE_MODULES = 128;
const MAX_STYLE_BYTES = 256 * 1024;

const MAX_RPC_BYTES = 1024 * 1024;
const MAX_RPC_CALLS_PER_SECOND = 120;

const ALLOWED_APPLICATION_MODULES = new Set([
  "process", "layout", "animation", "vdom", "cache", "router", "apps", "policy",
  "network", "scopedStore", "fs", "activities", "ux", "defaults", "documents"
]);
const APPLICATION_API_SURFACE_BINDER = Symbol.for("baklava.application.surface-binder");
import {
  APPLICATION_RPC_SCHEMAS,
  APPLICATION_RPC_SESSION_METHODS,
  validateApplicationRpcArguments
} from "./application-rpc-schema.js?v=0.10.5";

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

/** Build a serializable system EditorField node for the sandboxed Design API. */
export function createApplicationEditorField(props = {}, children = []) {
  if (!props || typeof props !== "object" || Array.isArray(props)) {
    throw new TypeError("EditorField props must be an object");
  }
  const prototype = Object.getPrototypeOf(props);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("EditorField props must be a plain object");
  }
  if (!Array.isArray(children)) throw new TypeError("EditorField children must be an array");
  return {
    kind: "component",
    component: "EditorField",
    props: { ...props },
    children: [...children]
  };
}

export function isResizeObserverLoopDiagnostic(event) {
  // Chromium reports this browser-generated ResizeObserver delivery warning as
  // a window error event. It is not an uncaught application exception and
  // must not terminate an otherwise healthy sandbox process.
  if (event?.error) return false;
  const message = String(event?.message || "").trim();
  return /^(?:ResizeObserver loop completed with undelivered notifications|ResizeObserver loop limit exceeded)\.?$/i.test(message);
}

export function sandboxDocument(styles = "", themeVariables = "") {
  const safeStyles = String(styles).replace(/<\/style/gi, "<\\/style");
  const safeTheme = String(themeVariables).replace(/[{}]/g, "");
  const cspMeta = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' blob: 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; navigate-to 'none'; prefetch-src 'none'; base-uri 'none'\">";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
${cspMeta}
<style>:root{${safeTheme}}</style>
<style>${safeStyles}</style>
<style>
html,body{width:100%;height:100%;margin:0;overflow:hidden;background:var(--md-sys-color-surface,#121318);color:var(--md-sys-color-on-surface,#e8eaf0);color-scheme:dark}
@media (prefers-reduced-motion: reduce){*,*::before,*::after{scroll-behavior:auto!important;animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;transition-delay:0ms!important}}
body{box-sizing:border-box}
#baklava-app-root{height:100%;min-height:0;width:100%;box-sizing:border-box;overflow:auto;overscroll-behavior:contain}
</style>
</head>
<body>
<div id="baklava-app-root"></div>
<script>${APPLICATION_CAPABILITY_LOCKDOWN_SCRIPT}</script>
<script>${isResizeObserverLoopDiagnostic.toString()}</script>
<script>${createInputApi.toString()}</script>
<script>${createUxLayoutSurface.toString()}</script>
<script>
let activePort=null;
let moduleUrls=[];
let importMapElement=null;
let appDisposer=null;
const pending=new Map();
const processSignalListeners=new Map();
let nextRequestId=0;
let disposed=false;
function createAppLocalizer(configuration){
  const listeners=new Set();
  let state={locale:"en",defaultLocale:"en",available:["en"],catalogs:{}};
  const lookup=(dictionary,key)=>{
    if(!dictionary||typeof dictionary!=="object")return undefined;
    if(Object.prototype.hasOwnProperty.call(dictionary,key))return dictionary[key];
    return String(key).split(".").reduce((value,part)=>
      value&&typeof value==="object"&&Object.prototype.hasOwnProperty.call(value,part)?value[part]:undefined,dictionary);
  };
  function update(next){
    const available=Array.isArray(next?.available)?next.available.filter(tag=>typeof tag==="string"&&/^[a-z]{2}(?:-[A-Z]{2})?$/.test(tag)):[];
    const fallback=typeof next?.defaultLocale==="string"?next.defaultLocale:"en";
    const defaultLocale=available.includes(fallback)?fallback:(available[0]||fallback);
    const requested=typeof next?.locale==="string"?next.locale:defaultLocale;
    const locale=available.length?(available.includes(requested)?requested:defaultLocale):requested;
    const catalogs=next?.catalogs&&typeof next.catalogs==="object"&&!Array.isArray(next.catalogs)?next.catalogs:{};
    const changed=state.locale!==locale;
    state={locale,defaultLocale,available:Object.freeze(available),catalogs};
    document.documentElement.lang=locale;
    if(changed)for(const listener of [...listeners]){try{listener(locale)}catch(error){console.error("Application locale subscriber failed",error)}}
  }
  update(configuration||{});
  const api=Object.freeze({
    get locale(){return state.locale},
    get available(){return state.available},
    has(key){return lookup(state.catalogs[state.locale],key)!==undefined||lookup(state.catalogs[state.defaultLocale],key)!==undefined},
    t(key,values={}){
      const template=lookup(state.catalogs[state.locale],key)??lookup(state.catalogs[state.defaultLocale],key)??key;
      const params=values&&typeof values==="object"&&!Array.isArray(values)?values:{};
      return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g,(_match,name)=>Object.hasOwn(params,name)?String(params[name]):"{"+name+"}");
    },
    subscribe(listener){
      if(typeof listener!=="function")throw new TypeError("Locale subscriber must be a function");
      listeners.add(listener);
      return ()=>listeners.delete(listener);
    }
  });
  return {api,update};
}
let updateAppLocale=()=>{};
let activitySurfaceCounter=0;
function createActivityDomFacade(remote){
  if(!remote||typeof remote.embedActivity!=="function")return remote;
  return Object.freeze({
    startActivity:intent=>remote.startActivity(intent),
    finishActivity:result=>remote.finishActivity(result),
    back:()=>remote.back(),
    async embedActivity(intent,container){
      if(!container||container.ownerDocument!==document||
          typeof container.getBoundingClientRect!=="function"){
        throw new TypeError("embedActivity requires an element from this application document");
      }
      const slotId="activity-slot-"+(++activitySurfaceCounter);
      container.dataset.baklavaActivitySlot=slotId;
      const bounds=()=>{
        const rect=container.getBoundingClientRect();
        return {x:rect.left,y:rect.top,width:rect.width,height:rect.height,
          viewportWidth:Math.max(1,window.innerWidth),viewportHeight:Math.max(1,window.innerHeight)};
      };
      const result=await remote.embedActivity(intent,slotId,bounds());
      let disposed=false;
      let timer=null;
      const update=()=>{
        if(disposed)return;
        if(timer!==null)clearTimeout(timer);
        timer=setTimeout(()=>{
          timer=null;
          if(disposed)return;
          remote.updateEmbeddedSurface(result.surfaceId,bounds()).catch(error=>{
            if(error?.code!=="EBUSY"&&error?.code!=="ESTALE")console.error("Embedded activity layout update failed",error);
          });
        },90);
      };
      const observer=typeof ResizeObserver==="function"?new ResizeObserver(update):null;
      observer?.observe(container);
      window.addEventListener("resize",update,{passive:true});
      window.addEventListener("scroll",update,true);
      return Object.freeze({
        surfaceId:result.surfaceId,
        update,
        async dispose(){
          if(disposed)return false;
          disposed=true;
          if(timer!==null)clearTimeout(timer);
          observer?.disconnect();
          window.removeEventListener("resize",update);
          window.removeEventListener("scroll",update,true);
          delete container.dataset.baklavaActivitySlot;
          return remote.unembedActivity(result.surfaceId);
        }
      });
    }
  });
}
let apiProcessExit=code=>Promise.resolve();
let executionSamplePending=0;
let executionSampleTimer=null;
const postAccountingTimeout=globalThis.setTimeout.bind(globalThis);
function flushExecutionSamples(){
  executionSampleTimer=null;
  if(disposed||!activePort||executionSamplePending<=0)return;
  const durationMs=Math.min(60000,executionSamplePending);
  executionSamplePending=0;
  try{activePort.postMessage({type:"EXECUTION_SAMPLE",durationMs})}catch{}
}
let apiProcessAccount=durationMs=>{
  const value=Number(durationMs);
  if(activePort&&Number.isFinite(value)&&value>0&&value<=60000){
    executionSamplePending=Math.min(60000,executionSamplePending+value);
    if(executionSampleTimer===null)executionSampleTimer=postAccountingTimeout(flushExecutionSamples,250);
  }
  return Promise.resolve();
};
function installExecutionAccounting(){
  const proto=globalThis.EventTarget?.prototype;
  if(!proto||proto.__baklavaExecutionAccounting)return;
  const nativeAdd=proto.addEventListener;
  const nativeRemove=proto.removeEventListener;
  const registrations=new WeakMap();
  Object.defineProperty(proto,"__baklavaExecutionAccounting",{value:true});
  proto.addEventListener=function(type,listener,options){
    if(!listener||(typeof listener!=="function"&&typeof listener.handleEvent!=="function")){
      return nativeAdd.call(this,type,listener,options);
    }
    const capture=typeof options==="boolean"?options:Boolean(options?.capture);
    let targetMap=registrations.get(this);
    if(!targetMap){targetMap=new Map();registrations.set(this,targetMap)}
    const key=String(type)+"|"+capture;
    let listeners=targetMap.get(key);
    if(!listeners){listeners=new Map();targetMap.set(key,listeners)}
    let wrapped=listeners.get(listener);
    if(!wrapped){
      wrapped=function(event){
        const started=performance.now();
        try{
          return typeof listener==="function"
            ? listener.call(this,event)
            : listener.handleEvent.call(listener,event);
        }finally{
          const durationMs=Math.max(0,performance.now()-started);
          if(durationMs>0)void apiProcessAccount(durationMs).catch(()=>{});
        }
      };
      listeners.set(listener,wrapped);
    }
    return nativeAdd.call(this,type,wrapped,options);
  };
  proto.removeEventListener=function(type,listener,options){
    const capture=typeof options==="boolean"?options:Boolean(options?.capture);
    const key=String(type)+"|"+capture;
    const wrapped=registrations.get(this)?.get(key)?.get(listener);
    return nativeRemove.call(this,type,wrapped||listener,options);
  };

  for(const timerName of ["setTimeout","setInterval","requestAnimationFrame"]){
    const nativeTimer=globalThis[timerName];
    if(typeof nativeTimer!=="function"||nativeTimer.__baklavaExecutionAccounting)continue;
    const wrappedTimer=function(callback,...values){
      if(typeof callback!=="function")return nativeTimer.call(this,callback,...values);
      return nativeTimer.call(this,function(...callbackArgs){
        const started=performance.now();
        try{return callback.apply(this,callbackArgs)}
        finally{
          const durationMs=Math.max(0,performance.now()-started);
          if(durationMs>0)apiProcessAccount(durationMs);
        }
      },...values);
    };
    Object.defineProperty(wrappedTimer,"__baklavaExecutionAccounting",{value:true});
    globalThis[timerName]=wrappedTimer;
  }
}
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
function createApplicationEditorField(props = {}, children = []) {
  if (!props || typeof props !== "object" || Array.isArray(props)) {
    throw new TypeError("EditorField props must be an object");
  }
  const prototype = Object.getPrototypeOf(props);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("EditorField props must be a plain object");
  }
  if (!Array.isArray(children)) throw new TypeError("EditorField children must be an array");
  return {
    kind: "component",
    component: "EditorField",
    props: { ...props },
    children: [...children]
  };
}

/**
 * App-side UX facade. Popup lifecycle is owned by UX; Design remains the host
 * semantic renderer. EditorField remains a serializable semantic tree.
 */
function createApplicationUxFacade(remoteUx) {
  if (!remoteUx || typeof remoteUx !== "object") {
    throw new TypeError("Remote UX API is incomplete");
  }
  const popupMethods = ["openPopup", "openDialog", "updatePopup", "closePopup"];
  if (!popupMethods.every(name => typeof remoteUx[name] === "function")) {
    return Object.freeze({ api: remoteUx, dispatchDesignEvent() {} });
  }
  const listeners = new Set();
  const handles = new Map();
  const handleParents = new Map();
  const resolveId = handle => typeof handle === "string" ? handle : String(handle?.id || "");
  const closeHandle = async id => {
    const handle = handles.get(id);
    if (!handle) return false;
    for (const [childId, parentId] of [...handleParents]) {
      if (parentId === id) await closeHandle(childId);
    }
    handles.delete(id);
    handleParents.delete(id);
    return remoteUx.closePopup(id);
  };
  const open = async (method, tree, options = {}) => {
    const result = await remoteUx[method](tree, options);
    const id = String(result?.id || "");
    if (!id) throw Object.assign(new Error("System UX returned an invalid popup handle"), { code: "EIO" });
    const handle = Object.freeze({
      id,
      async update(nextTree) {
        if (!handles.has(id)) throw Object.assign(new Error("UX popup is closed"), { code: "ESTALE" });
        return remoteUx.updatePopup(id, nextTree);
      },
      close() { return closeHandle(id); }
    });
    handles.set(id, handle);
    if (options?.parentId) handleParents.set(id, String(options.parentId));
    return handle;
  };
  const forgetHandle = id => {
    for (const [childId, parentId] of [...handleParents]) {
      if (parentId === id) forgetHandle(childId);
    }
    handles.delete(id);
    handleParents.delete(id);
  };
  const dispatchDesignEvent = event => {
    if (event?.type === "baklava:design-dismiss" && typeof event.popupId === "string") {
      forgetHandle(event.popupId);
    }
    for (const handler of [...listeners]) {
      try { handler(event); }
      catch (error) { console.error("Application UX event handler failed", error); }
    }
  };
  const api = Object.freeze({
    ...remoteUx,
    openPopup: (tree, options) => open("openPopup", tree, options),
    openDialog: (tree, options) => open("openDialog", tree, options),
    openMenu: (tree, options = {}) => {
      if (tree?.kind !== "component" || tree.component !== "Menu") {
        return Promise.reject(new TypeError("openMenu requires a semantic Menu tree"));
      }
      const anchorId = options?.anchorId;
      if (typeof anchorId !== "string" || !/^[a-zA-Z0-9._:-]{1,160}$/.test(anchorId)) {
        return Promise.reject(new TypeError("openMenu requires an exact semantic button anchorId"));
      }
      return open("openPopup", tree, {
        ...options,
        modal: false, placement: "bottom", dismissOnEscape: true,
        dismissOnOutside: true, anchorId
      });
    },
    updatePopup: (handle, tree) => {
      const id = resolveId(handle);
      if (!handles.has(id)) return Promise.reject(Object.assign(new Error("UX popup is closed"), { code: "ESTALE" }));
      return remoteUx.updatePopup(id, tree);
    },
    closePopup: handle => closeHandle(resolveId(handle)),
    async handleBack() {
      const ids = [...handles.keys()];
      const id = ids.at(-1);
      if (!id) return false;
      return closeHandle(id);
    },
    editorField: createApplicationEditorField,
    openEditorField: (props = {}, children = [], options = {}) => {
      if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("EditorField popup options must be an object");
      }
      return open("openPopup", createApplicationEditorField(props, children), {
        modal: false,
        ...options
      });
    },
    onEvent(handler) {
      if (typeof handler !== "function") throw new TypeError("UX event subscriber must be a function");
      listeners.add(handler);
      return () => listeners.delete(handler);
    }
  });
  return Object.freeze({ api, dispatchDesignEvent });
}

function makeApi(shape,session,version,localeConfiguration){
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
  const processApi=api.process||{};
  api.process=Object.freeze({
    ...processApi,
    kill: processApi.signal,
    heap: Object.freeze({
      allocate: processApi.heapAllocate,
      write: processApi.heapWrite,
      read: processApi.heapRead,
      store: processApi.heapStoreObject,
      load: processApi.heapLoadObject,
      release: processApi.heapRelease
    }),
    pid:String(session.processId||""),
    args:session.args??null,
    on(signal,handler){
      if(typeof signal!=="string"||typeof handler!=="function")throw new TypeError("process.on(signal, handler) requires a signal and function");
      const set=processSignalListeners.get(signal)||new Set();
      set.add(handler);processSignalListeners.set(signal,set);
      return ()=>set.delete(handler);
    }
  });
  let dispatchDesignEvent=()=>{};
  let dispatchAnimationFrame=()=>{};
  const animationFrameListeners=new Set();
  if(api.animation){
    api.animation=Object.freeze({
      ...api.animation,
      onFrame(handler){
        if(typeof handler!=="function")throw new TypeError("animation.onFrame requires a callback");
        animationFrameListeners.add(handler);
        return ()=>animationFrameListeners.delete(handler);
      },
      subscribe(handler){return this.onFrame(handler)}
    });
    dispatchAnimationFrame=frame=>{
      if(!frame||!Array.isArray(frame.tracks))return;
      for(const handler of [...animationFrameListeners]){
        try{handler(frame)}catch(error){console.error("Animation frame subscriber failed",error)}
      }
    };
  }
  const localizer=createAppLocalizer(localeConfiguration);
  api.i18n=localizer.api;
  api.input=createInputApi(window,()=>api.policy?.check?.("input.events").then(Boolean));
  const remoteActivities=api.activities;
  if(api.activities)api.activities=createActivityDomFacade(api.activities);
  if(api.ux){
    const remoteUx=api.ux;
    const facade=createApplicationUxFacade(remoteUx);
    dispatchDesignEvent=facade.dispatchDesignEvent;
    if(remoteActivities){
      const layoutApi=createUxLayoutSurface({
        root:document.getElementById("baklava-app-root"),
        remoteUx, activities:remoteActivities, session, animation:api.animation
      });
      api.ux=Object.freeze({ ...facade.api, ...layoutApi });
    } else {
      api.ux=facade.api;
    }
  }
  const handleBackKeyDown = event => {
    if (!event || event.defaultPrevented || event.isComposing || event.repeat) return;
    const backKey = event.key === "Escape" || event.key === "BrowserBack" ||
      (event.altKey && event.key === "ArrowLeft");
    if (!backKey) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    Promise.resolve(api.ux?.handleBack?.()).then(handled => {
      if (handled !== true) return api.activities?.back?.();
      return true;
    }).catch(error => console.warn("Application Back navigation failed", error));
  };
  document.addEventListener("keydown", handleBackKeyDown, true);
  updateAppLocale=localizer.update;
  return Object.freeze({api:Object.freeze(api),dispatchDesignEvent,dispatchAnimationFrame});
}
function installMediatedAudioApi(){
  const sampleRate=48000, blockSize=1024;
  const contexts=new Set();
  class AudioParamFacade{
    constructor(value){this.value=Number(value)||0}
    setValueAtTime(value){this.value=Number(value);return this}
    linearRampToValueAtTime(value){this.value=Number(value);return this}
    exponentialRampToValueAtTime(value){this.value=Math.max(0.0001,Number(value));return this}
    cancelScheduledValues(){return this}
    setTargetAtTime(value){this.value=Number(value);return this}
  }
  class AudioBufferFacade{
    constructor(channels,length,rate){
      if(!Number.isInteger(channels)||channels<1||channels>2||!Number.isInteger(length)||length<1||length>sampleRate*30)throw new RangeError("AudioBuffer dimensions are outside the mediated audio limits");
      this.numberOfChannels=channels;this.length=length;this.sampleRate=rate;this.duration=length/rate;
      this._data=Array.from({length:channels},()=>new Float32Array(length));
    }
    getChannelData(channel){if(!Number.isInteger(channel)||!this._data[channel])throw new RangeError("Invalid AudioBuffer channel");return this._data[channel]}
    copyToChannel(source,channel,start=0){this.getChannelData(channel).set(source.subarray(0,Math.max(0,this.length-start)),start)}
    copyFromChannel(destination,channel,start=0){destination.set(this.getChannelData(channel).subarray(start,start+destination.length))}
  }
  class NodeFacade{
    constructor(context,type){this.context=context;this.type=type;this.connections=[];this.gain=new AudioParamFacade(1);this.frequency=new AudioParamFacade(440);this.detune=new AudioParamFacade(0);this.playbackRate=new AudioParamFacade(1);this.buffer=null;this.started=false;this.stopped=false;this.startAt=0;this.offset=0;this.loop=false;this.waveType="sine"}
    connect(destination){if(destination?.context!==this.context)throw new TypeError("Audio nodes must belong to the same mediated context");this.connections.push(destination);return destination}
    disconnect(){this.connections=[]}
    start(when=0,offset=0){if(this.started)throw new Error("Audio source can only be started once");this.started=true;this.startAt=Math.max(0,Number(when)||0);this.offset=Math.max(0,Number(offset)||0);this.context._ensurePump()}
    stop(){this.stopped=true}
    set type(value){this.waveType=String(value)}
    get type(){return this.waveType}
  }
  class AudioContextFacade{
    constructor(options={}){
      this.sampleRate=sampleRate;this.state="running";this.currentTime=0;this.baseLatency=blockSize/sampleRate;
      this.category=options?.category||"media";
      if(!["media","notification","alarm"].includes(this.category))throw new TypeError("Unknown audio category");
      this._nodes=[];this._timer=null;this._phase=0;this._closed=false;
      this.destination=new NodeFacade(this,"destination");contexts.add(this);
    }
    createGain(){const node=new NodeFacade(this,"gain");this._nodes.push(node);return node}
    createOscillator(){const node=new NodeFacade(this,"oscillator");this._nodes.push(node);return node}
    createBuffer(channels,length,rate=sampleRate){return new AudioBufferFacade(channels,length,rate)}
    createBufferSource(){const node=new NodeFacade(this,"buffer-source");this._nodes.push(node);return node}
    createMediaElementSource(){throw new DOMException("HTML media elements are not a direct output path; decode audio and use a mediated AudioBufferSourceNode","NotSupportedError")}
    createScriptProcessor(){throw new DOMException("ScriptProcessorNode is unavailable; use AudioBufferSourceNode","NotSupportedError")}
    createAnalyser(){throw new DOMException("AnalyserNode is unavailable in the mediated audio facade","NotSupportedError")}
    async decodeAudioData(data){
      const bytes=new Uint8Array(data);
      if(bytes.length<44||String.fromCharCode(...bytes.subarray(0,4))!=="RIFF"||String.fromCharCode(...bytes.subarray(8,12))!=="WAVE")throw new DOMException("Only PCM WAV audio can be decoded by the mediated facade","NotSupportedError");
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      let offset=12,format=0,channels=0,rate=0,bits=0,dataOffset=-1,dataLength=0;
      while(offset+8<=bytes.length){const id=String.fromCharCode(...bytes.subarray(offset,offset+4));const size=view.getUint32(offset+4,true);const start=offset+8;if(id==="fmt "){format=view.getUint16(start,true);channels=view.getUint16(start+2,true);rate=view.getUint32(start+4,true);bits=view.getUint16(start+14,true)}else if(id==="data"){dataOffset=start;dataLength=Math.min(size,bytes.length-start);break}offset=start+size+(size&1)}
      if(format!==1||![1,2].includes(channels)||![8,16,24,32].includes(bits)||dataOffset<0||!rate)throw new DOMException("Unsupported WAV encoding","NotSupportedError");
      const bytesPerSample=bits/8,length=Math.floor(dataLength/(bytesPerSample*channels));const buffer=this.createBuffer(channels,length,rate);
      for(let channel=0;channel<channels;channel++){const output=buffer.getChannelData(channel);for(let i=0;i<length;i++){const pos=dataOffset+(i*channels+channel)*bytesPerSample;let value;if(bits===8)value=(view.getUint8(pos)-128)/128;else if(bits===16)value=view.getInt16(pos,true)/32768;else if(bits===24){let n=view.getUint8(pos)|(view.getUint8(pos+1)<<8)|(view.getUint8(pos+2)<<16);if(n&0x800000)n|=0xff000000;value=n/8388608}else value=view.getInt32(pos,true)/2147483648;output[i]=value}}
      return buffer;
    }
    _connected(node,seen=new Set()){if(node===this.destination)return true;if(seen.has(node))return false;seen.add(node);return node.connections.some(next=>this._connected(next,seen))}
    _gain(node,seen=new Set()){if(node===this.destination||seen.has(node))return 1;seen.add(node);return node.type==="gain"?node.gain.value*node.connections.reduce((sum,next)=>sum+this._gain(next,new Set(seen)),0):node.connections.reduce((sum,next)=>sum+this._gain(next,new Set(seen)),0)}
    _ensurePump(){if(this._timer||this._closed)return;this._timer=setInterval(()=>this._renderBlock(),Math.round(blockSize/sampleRate*1000))}
    _renderBlock(){
      if(this.state!=="running"||this._closed)return;
      const output=new Float32Array(blockSize);let active=false;
      for(const node of this._nodes){
        if(!node.started||node.stopped||!this._connected(node))continue;
        const startSample=Math.max(0,Math.floor((node.startAt-this.currentTime)*sampleRate));
        const gain=this._gain(node);
        if(node.type==="oscillator"){
          active=true;const frequency=Math.max(0,Math.min(20000,node.frequency.value));const phaseStep=frequency/sampleRate;
          for(let i=startSample;i<blockSize;i++){let wave=node.waveType==="square"?(Math.sin(2*Math.PI*this._phase)>=0?1:-1):node.waveType==="sawtooth"?2*(this._phase-Math.floor(this._phase+0.5)):node.waveType==="triangle"?2*Math.abs(2*(this._phase-Math.floor(this._phase+0.5)))-1:Math.sin(2*Math.PI*this._phase);output[i]+=wave*gain;this._phase=(this._phase+phaseStep)%1}
        }else if(node.type==="buffer-source"&&node.buffer){
          active=true;const source=node.buffer.getChannelData(0);const ratio=node.buffer.sampleRate/sampleRate*Math.max(0.01,node.playbackRate.value);
          for(let i=startSample;i<blockSize;i++){let pos=Math.floor((this.currentTime+i/sampleRate-node.startAt)*sampleRate*ratio+node.offset*node.buffer.sampleRate);if(node.loop&&source.length)pos%=source.length;if(pos>=0&&pos<source.length)output[i]+=source[pos]*gain}
        }
      }
      this.currentTime+=blockSize/sampleRate;
      if(active){for(let i=0;i<output.length;i++)output[i]=Math.max(-1,Math.min(1,output[i]));try{activePort.postMessage({type:"AUDIO_FRAME",samples:output,sampleRate,category:this.category})}catch{}}
      if(!active&&this._nodes.every(node=>node.stopped||!node.started)){clearInterval(this._timer);this._timer=null}
    }
    async resume(){if(this._closed)throw new DOMException("AudioContext is closed","InvalidStateError");this.state="running";this._ensurePump()}
    async suspend(){this.state="suspended"}
    async close(){if(this._closed)return;this._closed=true;this.state="closed";if(this._timer)clearInterval(this._timer);this._timer=null;this._nodes.length=0;contexts.delete(this)}
  }
  class AudioFacade {
    constructor(source="") {
      this.src=String(source||"");this.volume=1;this.loop=false;this.preload="auto";
      this._context=new AudioContextFacade({category:"media"});this._gain=this._context.createGain();
      this._gain.connect(this._context.destination);this._source=null;this.currentTime=0;
    }
    async play(){
      if(!this.src.startsWith("data:audio/wav;base64,"))throw new DOMException("Mediated Audio supports PCM WAV data URLs; use AudioContext for decoded buffers","NotSupportedError");
      const raw=atob(this.src.slice(this.src.indexOf(",")+1));const bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
      const buffer=await this._context.decodeAudioData(bytes.buffer);
      this._source=this._context.createBufferSource();this._source.buffer=buffer;this._source.loop=this.loop;
      this._source.connect(this._gain);this._gain.gain.value=Math.max(0,Math.min(1,Number(this.volume)||0));this._source.start();
      return undefined;
    }
    pause(){try{this._source?.stop()}catch{}this._source=null}
    load(){}
  }
  Object.defineProperty(globalThis,"AudioContext",{value:AudioContextFacade,writable:false,configurable:false});
  Object.defineProperty(globalThis,"webkitAudioContext",{value:AudioContextFacade,writable:false,configurable:false});
  Object.defineProperty(globalThis,"Audio",{value:AudioFacade,writable:false,configurable:false});
  Object.defineProperty(globalThis,"__baklavaStopMediatedAudio",{value:()=>{
    for(const context of [...contexts]){if(context._timer)clearInterval(context._timer);context._timer=null;context.state="suspended"}
  },writable:false,configurable:false});
  window.addEventListener("pagehide",()=>{for(const context of [...contexts])void context.close()},{once:true});
}
window.addEventListener("message",async event=>{
  if(event.source!==parent)return;
  if(event.data?.type==="BAKLAVA_PROCESS_SIGNAL"){
    const {signal,detail}=event.data;
    const handlers=[...(processSignalListeners.get(signal)||[])];
    if(!handlers.length){
      const defaults={SIGTERM:143,SIGINT:130,SIGHUP:129,SIGUSR1:138,SIGUSR2:140};
      if(Object.hasOwn(defaults,signal))void apiProcessExit(defaults[signal]);
      return;
    }
    for(const handler of handlers){
      try{await handler({signal,detail})}
      catch(error){void apiProcessExit(1);return}
    }
    return;
  }
  if(event.data?.type!=="BAKLAVA_SANDBOX_BOOT"||!event.ports?.[0]||activePort)return;
  const payload=event.data.payload||{};
  activePort=event.ports[0];
  installMediatedAudioApi();
  let dispatchDesignEvent=()=>{};
  let dispatchAnimationFrame=()=>{};
  let activeCore=null;
  activePort.onmessage=messageEvent=>{
    const message=messageEvent.data;
    if(message?.type==="AUDIO_FRAME_REJECTED"){
      try{globalThis.__baklavaStopMediatedAudio?.()}catch{}
      return;
    }
    if(message?.type==="SYSTEM_BACK_REQUEST"){
      const requestId=Number(message.requestId);
      if(!Number.isSafeInteger(requestId)||requestId<1)return;
      Promise.resolve().then(async()=>{
        const uxAvailable=typeof activeCore?.ux?.handleBack==="function";
        const activityAvailable=typeof activeCore?.activities?.back==="function";
        const uxHandled=uxAvailable ? await activeCore.ux.handleBack() : false;
        const activityResult=uxHandled===true ? false :
          activityAvailable ? await activeCore.activities.back() : false;
        return {handled:uxHandled===true || Boolean(activityResult),uxAvailable,activityAvailable,
          uxHandled:uxHandled===true,activityResult:activityResult===true || Boolean(activityResult)};
      }).then(result=>{
        try{activePort.postMessage({type:"SYSTEM_BACK_RESULT",requestId,...result})}catch{}
      },error=>{
        console.warn("System Back request failed",error);
        try{activePort.postMessage({type:"SYSTEM_BACK_RESULT",requestId,handled:false,error:String(error?.message||error)})}catch{}
      });
      return;
    }
    if(message?.type==="RPC_FATAL"){
      rejectPending(Object.assign(new Error(message.error?.message||"Application API transport failed"),{code:message.error?.code||"EIO"}));
      return;
    }
    if(message?.type==="LOCALE_CHANGE"){
      updateAppLocale(message.localization||{});
      return;
    }
    if(message?.type==="DESIGN_EVENT"){
      dispatchDesignEvent({type:String(message.eventType||""),...(message.detail||{})});
      return;
    }
    if(message?.type==="ANIMATION_FRAME"){
      dispatchAnimationFrame(message.frame||{});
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
      flushExecutionSamples();
      if(executionSampleTimer!==null){clearTimeout(executionSampleTimer);executionSampleTimer=null}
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
  window.addEventListener("error",event=>{
    if(isResizeObserverLoopDiagnostic(event))return;
    fail(event.error||event.message);
  });
  window.addEventListener("unhandledrejection",event=>fail(event.reason));
  try{
    const session=Object.freeze({
      appId:String(payload.session?.appId||""),
      uid:String(payload.session?.uid||""),
      sandboxMode:String(payload.session?.sandboxMode||"standard"),
      // Informational package identity only; Kernel authorization remains the
      // sole authority for every privileged operation.
      isPrivApp:payload.session?.isPrivApp===true,
      processId:String(payload.session?.processId||""),
      args:payload.session?.args??null
    });
    const apiContext=makeApi(payload.apiShape||{},session,payload.apiVersion||"",payload.localization||{});
    const core=apiContext.api;
    activeCore=core;
    dispatchDesignEvent=apiContext.dispatchDesignEvent;
    dispatchAnimationFrame=apiContext.dispatchAnimationFrame;
    apiProcessExit=code=>core.process?.exit?.(code)??Promise.resolve();
    installExecutionAccounting();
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
    const mountStarted=performance.now();
    const result=mount(document.getElementById("baklava-app-root"),{
      core,session,windowId:String(payload.windowId||"")
    });
    const mountExecutionMs=Math.max(0,performance.now()-mountStarted);
    if(mountExecutionMs>0)void apiProcessAccount(mountExecutionMs).catch(()=>{});
    const mountedResult=result&&typeof result.then==="function"?await result:result;
    if(typeof mountedResult==="function")appDisposer=mountedResult;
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
  root, api, session, modules, entry, styles = "", apiShape, localization = null,
  windowId = "", onError = () => {}, registerProcessRuntime = null,
  accountExecution = null,
  documentRef = globalThis.document, timeoutMs = 15000
}) {
  if (!root || !documentRef || !api || !session) throw new TypeError("Sandbox mount dependencies are required");
  const packageModules = prepareSandboxModules(modules, entry);
  const css = String(styles ?? "");
  if (new TextEncoder().encode(css).byteLength > MAX_STYLE_BYTES) {
    throw Object.assign(new Error("Application stylesheet exceeds 256 KiB"), { code: "EFBIG" });
  }
  const frame = documentRef.createElement("iframe");
  frame.className = "baklava-app-sandbox";
  const activityLayer = documentRef.createElement("div");
  activityLayer.className = "baklava-activity-layer";
  activityLayer.dataset.baklavaActivityLayer = "true";
  // Security profile levels alter Kernel grants, never the isolation boundary.
  // Even Root/System apps use the same opaque-origin iframe and capability broker.
  frame.title = "Isolated application surface";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("allow", "autoplay 'none'; camera 'none'; microphone 'none'; geolocation 'none'; midi 'none'; usb 'none'; serial 'none'; bluetooth 'none'; hid 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; fullscreen 'none'; payment 'none'; screen-wake-lock 'none'; speaker-selection 'none'; web-share 'none'");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("loading", "eager");
  frame.srcdoc = sandboxDocument(css, collectThemeVariables(root, documentRef));
  frame.dataset.sandboxState = "created";

  const channel = new MessageChannel();
  let settled = false;
  let handleControlMessage = () => {};
  let boundApi = api;
  let boundApiShape = apiShape;
  const designEventTypes = [
    "baklava:design-action", "baklava:design-change",
    "baklava:design-nswitch", "baklava:design-dismiss"
  ];
  const cleanScalar = value =>
    value === null || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ? value :
    typeof value === "string" ? value.slice(0, 2048) : null;
  const forwardDesignEvent = event => {
    const detail = event?.detail || {};
    try {
      channel.port1.postMessage({
        type: "DESIGN_EVENT",
        eventType: designEventTypes.includes(event?.type) ? event.type : "",
        detail: {
          action: typeof detail.action === "string" ? detail.action.slice(0, 128) : "",
          appId: typeof detail.appId === "string" ? detail.appId.slice(0, 64) : "",
          fieldKey: typeof detail.fieldKey === "string" ? detail.fieldKey.slice(0, 128) : "",
          value: cleanScalar(detail.value),
          popupId: typeof detail.popupId === "string" ? detail.popupId.slice(0, 64) : "",
          reason: typeof detail.reason === "string" ? detail.reason.slice(0, 32) : "",
          trusted: detail.originalEvent?.isTrusted === true
        }
      });
    } catch (error) {
      console.warn("Application Design event forwarding failed", error);
    }
  };
  const activeDesignEvents = typeof api[APPLICATION_API_SURFACE_BINDER] === "function";
  if (activeDesignEvents) {
    for (const type of designEventTypes) root.addEventListener(type, forwardDesignEvent);
    const uxSurface = api[APPLICATION_API_SURFACE_BINDER]({ root, session });
    boundApi = Object.freeze({ ...api, ux: Object.freeze({ ...api.ux, ...uxSurface }) });
    boundApiShape = createApplicationApiShape(boundApi);
  }
  const closeBroker = createApplicationRpcBroker({
    api: boundApi, session, apiShape: boundApiShape, port: channel.port1,
    onMessage: message => handleControlMessage(message)
  });
  let disposed = false;
  let disposeAnimationFrames = null;
  const animationBinder = api[APPLICATION_API_ANIMATION_BINDER];
  if (typeof animationBinder === "function") {
    Promise.resolve(animationBinder({
      session,
      emit: frame => {
        if (disposed) return;
        try { channel.port1.postMessage({ type: "ANIMATION_FRAME", frame }); }
        catch (error) { console.warn("Animation frame forwarding failed", error); }
      }
    })).then(unsubscribe => {
      if (typeof unsubscribe !== "function") return;
      if (disposed) unsubscribe();
      else disposeAnimationFrames = unsubscribe;
    }).catch(error => console.warn("Animation frame subscription unavailable", error));
  }
  let runtimeReady = false;
  let systemBackSequence = 0;
  const pendingSystemBack = new Map();
  const queuedSignals = [];
  let timeout = null;

  const requestSystemBack = () => {
    if (disposed || !runtimeReady) return Promise.resolve(false);
    const requestId = ++systemBackSequence;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pendingSystemBack.delete(requestId);
        resolve(false);
      }, 1500);
      pendingSystemBack.set(requestId, { resolve, timer });
      try { channel.port1.postMessage({ type: "SYSTEM_BACK_REQUEST", requestId }); }
      catch {
        clearTimeout(timer);
        pendingSystemBack.delete(requestId);
        resolve(false);
      }
    });
  };

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    for (const pending of pendingSystemBack.values()) {
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    pendingSystemBack.clear();
    try { disposeAnimationFrames?.(); } catch {}
    disposeAnimationFrames = null;
    if (timeout) clearTimeout(timeout);
    if (activeDesignEvents) {
      for (const type of designEventTypes) root.removeEventListener(type, forwardDesignEvent);
    }
    try { channel.port1.postMessage({ type: "DISPOSE" }); } catch {}
    closeBroker();
    try { channel.port2.close(); } catch {}
    frame.remove();
    activityLayer.remove();
  };
  cleanup.activityLayer = activityLayer;
  // WindowManager invokes this host-owned callback for the taskbar/system Back
  // action. The request travels only over this Activity's private MessagePort.
  cleanup.handleBack = requestSystemBack;
  try {
    await registerProcessRuntime?.({
      signal: (signal, detail) => {
        if (disposed) return;
        if (!runtimeReady) queuedSignals.push({ signal, detail });
        else frame.contentWindow?.postMessage({
          type: "BAKLAVA_PROCESS_SIGNAL", signal, detail
        }, "*");
      },
      terminate: () => cleanup()
    });
  } catch (error) {
    cleanup();
    throw error;
  }
  cleanup.setLocale = next => {
    if (disposed) return false;
    try {
      channel.port1.postMessage({ type: "LOCALE_CHANGE", localization: next || {} });
      return true;
    } catch { return false; }
  };

  let audioRateWindow = Date.now();
  let audioFrameCount = 0;
  let audioFramesInFlight = 0;
  return await new Promise((resolve, reject) => {
    const finishError = error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    handleControlMessage = message => {
      if (message?.type === "SYSTEM_BACK_RESULT") {
        const requestId = Number(message.requestId);
        const pending = pendingSystemBack.get(requestId);
        if (!pending) return;
        pendingSystemBack.delete(requestId);
        clearTimeout(pending.timer);
        cleanup.lastBackResult = message;
        pending.resolve(message.handled === true);
        return;
      }
      if (message?.type === "AUDIO_FRAME") {
        const samples = message.samples;
        const category = message.category ?? "media";
        const now = Date.now();
        if (now - audioRateWindow >= 1000 || now < audioRateWindow) {
          audioRateWindow = now;
          audioFrameCount = 0;
        }
        if (!(samples instanceof Float32Array) || samples.length < 1 || samples.length > 4096 ||
            message.sampleRate !== 48000 || !["media", "notification", "alarm"].includes(category) ||
            ++audioFrameCount > 60 || audioFramesInFlight >= 4 ||
            samples.some(value => !Number.isFinite(value) || Math.abs(value) > 1)) {
          try { channel.port1.postMessage({ type: "AUDIO_FRAME_REJECTED", code: "EACCES" }); } catch {}
          return;
        }
        audioFramesInFlight += 1;
        const audioFrame = { samples: new Float32Array(samples), sampleRate: 48000, category };
        Promise.resolve(boundApi.router.process(session, "audio.out.speaker", audioFrame))
          .catch(error => {
            try { channel.port1.postMessage({ type: "AUDIO_FRAME_REJECTED", code: String(error?.code || "EACCES") }); } catch {}
            if (error?.code !== "EACCES" && error?.code !== "ENOTCONN") onError(error);
          })
          .finally(() => { audioFramesInFlight = Math.max(0, audioFramesInFlight - 1); });
        return;
      }
      if (message?.type === "EXECUTION_SAMPLE") {
        const durationMs = Number(message.durationMs);
        if (typeof accountExecution === "function" &&
            Number.isFinite(durationMs) && durationMs > 0 && durationMs <= 60000) {
          Promise.resolve(accountExecution(durationMs)).catch(() => {});
        }
      } else if (message?.type === "MOUNTED") {
        frame.dataset.sandboxState = "mounted";
        runtimeReady = true;
        for (const queued of queuedSignals.splice(0)) {
          frame.contentWindow?.postMessage({
            type: "BAKLAVA_PROCESS_SIGNAL", signal: queued.signal, detail: queued.detail
          }, "*");
        }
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
          apiShape: boundApiShape,
          localization,
          session: {
            appId: session.appId,
            uid: session.uid,
            sandboxMode: session.sandboxMode,
            isPrivApp: session.isPrivApp === true,
            processId: session.processId,
            args: session.args ?? null
          },
          windowId
        }
      }, "*", [channel.port2]);
      frame.dataset.sandboxState = "boot-sent";
    }, { once: true });
    root.replaceChildren(frame, activityLayer);
  });
}