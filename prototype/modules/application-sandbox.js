const MAX_ENTRY_BYTES = 1024 * 1024;
const MAX_PACKAGE_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGE_MODULES = 128;
const MAX_STYLE_BYTES = 256 * 1024;
const MAX_RPC_BYTES = 1024 * 1024;
const MAX_RPC_CALLS_PER_SECOND = 120;

const ALLOWED_APPLICATION_MODULES = new Set([
  "process", "layout", "animation", "vdom", "cache", "router", "policy",
  "network", "scopedStore", "fs", "activities", "design"
]);
const APPLICATION_API_SURFACE_BINDER = Symbol.for("baklava.application.surface-binder");
import {
  APPLICATION_RPC_SCHEMAS,
  APPLICATION_RPC_SESSION_METHODS,
  validateApplicationRpcArguments
} from "./application-rpc-schema.js?v=0.9.8";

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

function sandboxDocument(styles = "", themeVariables = "", unsandboxed = false) {
  const safeStyles = String(styles).replace(/<\/style/gi, "<\\/style");
  const safeTheme = String(themeVariables).replace(/[{}]/g, "");
  const cspMeta = unsandboxed ? "" :
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' blob: \'wasm-unsafe-eval\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src \'none\'; object-src \'none\'; frame-src \'none\'; child-src \'none\'; worker-src \'none\'; form-action \'none\'; base-uri \'none\'">';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
${cspMeta}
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
  const localizer=createAppLocalizer(localeConfiguration);
  api.i18n=localizer.api;
  if(api.activities)api.activities=createActivityDomFacade(api.activities);
  if(api.design){
    const remoteDesign=api.design;
    const listeners=new Set();
    const handles=new Map();
    const handleParents=new Map();
    const resolveId=handle=>typeof handle==="string"?handle:String(handle?.id||"");
    const closeHandle=async id=>{
      const handle=handles.get(id);
      if(!handle)return false;
      for(const [childId,parentId] of [...handleParents]){
        if(parentId===id)await closeHandle(childId);
      }
      handles.delete(id);
      handleParents.delete(id);
      return remoteDesign.closePopup(id);
    };
    const open=async(method,tree,options={})=>{
      const result=await remoteDesign[method](tree,options);
      const id=String(result?.id||"");
      if(!id)throw Object.assign(new Error("System Design returned an invalid popup handle"),{code:"EIO"});
      const handle=Object.freeze({
        id,
        async update(nextTree){
          if(!handles.has(id))throw Object.assign(new Error("Design popup is closed"),{code:"ESTALE"});
          return remoteDesign.updatePopup(id,nextTree);
        },
        close(){return closeHandle(id);}
      });
      handles.set(id,handle);
      if(options?.parentId)handleParents.set(id,String(options.parentId));
      return handle;
    };
    dispatchDesignEvent=event=>{
      for(const handler of [...listeners]){
        try{handler(event)}catch(error){console.error("Application Design event handler failed",error)}
      }
    };
    api.design=Object.freeze({
      openPopup:(tree,options)=>open("openPopup",tree,options),
      openDialog:(tree,options)=>open("openDialog",tree,options),
      updatePopup:(handle,tree)=>{
        const id=resolveId(handle);
        if(!handles.has(id))return Promise.reject(Object.assign(new Error("Design popup is closed"),{code:"ESTALE"}));
        return remoteDesign.updatePopup(id,tree);
      },
      closePopup:handle=>closeHandle(resolveId(handle)),
      onEvent(handler){
        if(typeof handler!=="function")throw new TypeError("Design event subscriber must be a function");
        listeners.add(handler);
        return ()=>listeners.delete(handler);
      }
    });
  }
  updateAppLocale=localizer.update;
  return Object.freeze({api:Object.freeze(api),dispatchDesignEvent});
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
  let dispatchDesignEvent=()=>{};
  activePort.onmessage=messageEvent=>{
    const message=messageEvent.data;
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
  window.addEventListener("error",event=>fail(event.error||event.message));
  window.addEventListener("unhandledrejection",event=>fail(event.reason));
  try{
    const session=Object.freeze({
      appId:String(payload.session?.appId||""),
      uid:String(payload.session?.uid||""),
      sandboxMode:String(payload.session?.sandboxMode||"standard"),
      processId:String(payload.session?.processId||""),
      args:payload.session?.args??null
    });
    const apiContext=makeApi(payload.apiShape||{},session,payload.apiVersion||"",payload.localization||{});
    const core=apiContext.api;
    dispatchDesignEvent=apiContext.dispatchDesignEvent;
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
  const unsandboxed = session.sandboxMode === "off";
  frame.title = unsandboxed ? "Unrestricted system application surface" : "Isolated application surface";
  if (!unsandboxed) frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("loading", "eager");
  frame.srcdoc = sandboxDocument(css, collectThemeVariables(root, documentRef), unsandboxed);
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
    const design = api[APPLICATION_API_SURFACE_BINDER]({ root, session });
    boundApi = Object.freeze({ ...api, design });
    boundApiShape = createApplicationApiShape(boundApi);
  }
  const closeBroker = createApplicationRpcBroker({
    api: boundApi, session, apiShape: boundApiShape, port: channel.port1,
    onMessage: message => handleControlMessage(message)
  });
  let disposed = false;
  let runtimeReady = false;
  const queuedSignals = [];
  let timeout = null;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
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

  return await new Promise((resolve, reject) => {
    const finishError = error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    handleControlMessage = message => {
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