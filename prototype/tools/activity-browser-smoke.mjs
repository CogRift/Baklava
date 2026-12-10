import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const cdpUrl = process.env.BAKLAVA_CDP_URL || "http://127.0.0.1:9226/json/list";
const browserUrl = process.env.BAKLAVA_BROWSER_URL || "http://127.0.0.1:8765/";
const tabsResponse = await fetch(cdpUrl);
if (!tabsResponse.ok) throw new Error("Chrome DevTools endpoint is unavailable: " + tabsResponse.status);
const tabs = await tabsResponse.json();
const target = tabs.find(item => item.type === "page" && item.url.startsWith(browserUrl));
if (!target) throw new Error("Open Baklava in Chrome first: " + browserUrl);

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let nextId = 0;
const pending = new Map();
const exceptions = [];
socket.addEventListener("message", event => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.exceptionThrown") {
    const details = message.params.exceptionDetails;
    exceptions.push({
      text: details.text,
      description: details.exception?.description || details.exception?.value || null,
      url: details.url || details.stackTrace?.callFrames?.[0]?.url || null
    });
  }
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
const call = (method, params = {}) => new Promise(resolve => {
  const id = ++nextId;
  pending.set(id, resolve);
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const response = await call("Runtime.evaluate", {
    expression, returnByValue: true, awaitPromise: true
  });
  if (response.error) throw new Error(response.error.message);
  if (response.result?.exceptionDetails) {
    throw new Error(response.result.exceptionDetails.exception?.description ||
      response.result.exceptionDetails.text);
  }
  return response.result?.result?.value;
};

try {
  await call("Runtime.enable");
  const nonce = randomUUID().replaceAll("-", "");
  const targetMain = "export function mount(root) { root.textContent = 'Target main'; return () => {}; }";
  const targetDetails = [
    "export function mount(root, { core }) {",
    "  const update = () => {",
    "    const label = core.i18n.t('label');",
    "    root.textContent = label;",
    "    parent.postMessage({type:'BAKLAVA_ACTIVITY_SMOKE_TARGET_LOCALE',locale:core.i18n.locale,label}, '*');",
    "  };",
    "  const unsubscribe = core.i18n.subscribe(update);",
    "  update();",
    "  return () => { unsubscribe(); parent.postMessage({type:'BAKLAVA_ACTIVITY_SMOKE_TARGET_DISPOSED'}, '*'); };",
    "}"
  ].join("\n");
  const parentMain = [
    "export async function mount(root, { core }) {",
    "  const host = document.createElement('div');",
    "  host.id = 'baklava-activity-smoke-slot';",
    "  host.style.cssText = 'width:420px;height:260px;position:relative;overflow:hidden';",
    "  root.append(host);",
    "  const publish = () => parent.postMessage({type:'BAKLAVA_ACTIVITY_SMOKE_PARENT_LOCALE',locale:core.i18n.locale,label:core.i18n.t('label')}, '*');",
    "  core.i18n.subscribe(publish);",
    "  publish();",
    "  const handle = await core.activities.embedActivity({appId:'com.example.publisher',activityId:'details',data:{itemId:'smoke-1'}}, host);",
    "  parent.postMessage({type:'BAKLAVA_ACTIVITY_SMOKE_EMBED_DONE',surfaceId:handle.surfaceId}, '*');",
    "  return async () => { await handle.dispose(); parent.postMessage({type:'BAKLAVA_ACTIVITY_SMOKE_PARENT_DISPOSED'}, '*'); };",
    "}"
  ].join("\n");
  const config = {
    nonce,
    targetMain,
    targetDetails,
    parentMain,
    ru: { label: "Встроенный экран" },
    en: { label: "Embedded screen" }
  };
  const expression = "(async()=>{" +
    "const config=" + JSON.stringify(config) + ";" +
    "const [{ActivityManager},{mountSandboxedApplication},{createApplicationApi},{createApplicationApiShape}]=await Promise.all([" +
    "import('/modules/activity-manager.js?smoke='+config.nonce)," +
    "import('/modules/application-sandbox.js?smoke='+config.nonce)," +
    "import('/modules/application-api.js?smoke='+config.nonce)," +
    "import('/modules/application-sandbox.js?smoke='+config.nonce)]);" +
    "const live=new Set(['smoke-parent','smoke-target-root']);" +
    "const sessions=new Map();" +
    "const parentRoot=document.createElement('div');" +
    "parentRoot.id='baklava-activity-browser-smoke';" +
    "parentRoot.style.cssText='position:relative;width:560px;height:420px;overflow:hidden;border:1px solid transparent';" +
    "document.body.append(parentRoot);" +
    "window.__baklavaActivitySmokeEvents=[];" +
    "const listener=e=>{if(typeof e.data?.type==='string'&&e.data.type.startsWith('BAKLAVA_ACTIVITY_SMOKE_'))window.__baklavaActivitySmokeEvents.push(e.data)};" +
    "window.addEventListener('message',listener);" +
    "const caller={appId:'com.example.consumer',uid:'smoke',userUid:'smoke',packageDistribution:'user',packageOwnerUid:'smoke',processId:'smoke-parent',sandboxMode:'standard'};" +
    "const publisher={appId:'com.example.publisher',uid:'smoke',userUid:'smoke',packageDistribution:'user',packageOwnerUid:'smoke',processId:'smoke-target-root',sandboxMode:'standard'};" +
    "let parentWindowCleanup=null;" +
    "const windows={" +
      "registerApp(){},unregisterApp(){},launch(){return 'smoke-window';}," +
      "getActivityHost(pid){if(pid!=='smoke-parent')return null;const activityLayer=parentRoot.querySelector('[data-baklava-activity-layer]');return activityLayer?{appId:caller.appId,activityLayer}:null;}," +
      "registerChildCleanup(pid,cleanup){if(pid!=='smoke-parent')return null;parentWindowCleanup=cleanup;return ()=>{if(parentWindowCleanup===cleanup)parentWindowCleanup=null;};},closeProcess(){return true;}" +
    "};" +
    "const systemServices={" +
      "processStatus(session){if(!session?.processId||!live.has(session.processId))throw Object.assign(new Error('stale process'),{code:'ESTALE'});return {processId:session.processId,state:'running'};}," +
      "processStart(descriptor){const session={appId:descriptor.appId,uid:descriptor.uid,userUid:descriptor.userUid||descriptor.uid,packageDistribution:descriptor.packageDistribution||'user',packageOwnerUid:descriptor.packageOwnerUid||descriptor.uid,processId:'smoke-child-'+(sessions.size+1),args:descriptor.args,sandboxMode:'standard'};live.add(session.processId);sessions.set(session.processId,session);return session;}," +
      "processAttachRuntime(session,executor){session.executor=executor;return true;},processAccountExecution(){},processTerminate(session){live.delete(session.processId);return true;}" +
    "};" +
    "const core={" +
      "version:'activity-smoke'," +
      "router:{list:()=>[],status:()=>({generation:1,routes:[]})}," +
      "process:{status:()=>({state:'running'})}," +
      "cache:{digest:async()=> 'hash',put:async()=>({}),get:async()=>null,status:()=>({usedBytes:0,objectCount:0})}," +
      "policy:{check:()=>true,request:async()=>({status:'granted'}),revoke:async()=>true}," +
      "network:{request:async()=>({}),status:()=>({}),detachHandler:()=>true}," +
      "scopedStore:{},fs:{}" +
    "};" +
    "const manager=new ActivityManager({core,windows,systemServices,mountSandboxedApplication,createApplicationApi,createApplicationApiShape});" +
    "const localization=locale=>({locale:locale==='en'?'en':'ru',defaultLocale:'ru',available:['ru','en'],catalogs:{ru:config.ru,en:config.en}});" +
    "await manager.setSystemLocale('ru');" +
    "manager.registerPackage({record:{id:'com.example.publisher',name:'Publisher',version:'1.0.0',activities:[" +
      "{id:'main',entry:'code/main.js',exported:true,embeddable:false,embeddableTo:[],actions:[],mimeTypes:[],launchMode:'singleTask',inputSchema:null}," +
      "{id:'details',entry:'code/details.js',exported:true,embeddable:true,embeddableTo:['com.example.consumer'],actions:[],mimeTypes:[],launchMode:'standard',inputSchema:{type:'object',properties:{itemId:{type:'string',minLength:1,maxLength:32}},required:['itemId'],additionalProperties:false}}" +
    "]}," +
    "session:publisher,modules:{'code/main.js':config.targetMain,'code/details.js':config.targetDetails}," +
    "getLocalization:async locale=>localization(locale||'ru'),windowProcessOptions:()=>({})});" +
    "const parentApi=createApplicationApi(core,{appId:caller.appId,activities:manager});" +
    "const parentMount=await mountSandboxedApplication({root:parentRoot,api:parentApi,session:caller," +
      "modules:{'code/main.js':config.parentMain},entry:'code/main.js',apiShape:createApplicationApiShape(parentApi)," +
      "localization:localization('ru'),registerProcessRuntime:()=>true,documentRef:document,timeoutMs:12000});" +
    "const layer=parentRoot.querySelector('[data-baklava-activity-layer]');" +
    "const surface=layer?.querySelector('[data-activity-surface]');" +
    "const childFrame=surface?.querySelector('iframe');" +
    "if(!surface||!childFrame||childFrame.dataset.sandboxState!=='mounted')throw new Error('Public activities.embedActivity did not mount a sandboxed child screen');" +
    "await manager.setSystemLocale('en');" +
    "parentMount.setLocale(localization('en'));" +
    "await new Promise(resolve=>setTimeout(resolve,120));" +
    "const events=window.__baklavaActivitySmokeEvents.slice();" +
    "const targetEnglish=events.some(item=>item.type==='BAKLAVA_ACTIVITY_SMOKE_TARGET_LOCALE'&&item.locale==='en'&&item.label==='Embedded screen');" +
    "const parentEnglish=events.some(item=>item.type==='BAKLAVA_ACTIVITY_SMOKE_PARENT_LOCALE'&&item.locale==='en'&&item.label==='Embedded screen');" +
    "if(!targetEnglish||!parentEnglish)throw new Error('Live locale update did not reach both parent and embedded screen: '+JSON.stringify(events));" +
    "const surfaceId=surface.dataset.activitySurface;" +
    "if(typeof parentMount.handleBack!=='function')throw new Error('Mounted Activity did not expose its supervisor-owned Back bridge');" +
    "const backHandled=await parentMount.handleBack();" +
    "if(backHandled!==true)throw new Error('System Back did not close the active embedded Activity: '+JSON.stringify(parentMount.lastBackResult||null));" +
    "if(parentRoot.querySelector('[data-activity-surface]')||live.has('smoke-child-1'))throw new Error('System Back left the embedded Activity mounted');" +
    "await parentMount();" +
    "await new Promise(resolve=>setTimeout(resolve,120));" +
    "const disposed=!parentRoot.querySelector('[data-activity-surface]')&& !live.has('smoke-child-1');" +
    "if(!disposed)throw new Error('Parent disposal did not terminate its embedded activity');" +
    "const disposedEvents=window.__baklavaActivitySmokeEvents.slice();" +
    "parentRoot.remove();window.removeEventListener('message',listener);delete window.__baklavaActivitySmokeEvents;" +
    "return {surfaceId,childSandboxState:childFrame.dataset.sandboxState,backHandled,backResult:parentMount.lastBackResult,events,disposed,disposedEvents};" +
    "})()";
  const result = await evaluate(expression);
  assert.equal(result.disposed, true);
  assert.equal(result.backHandled, true);
  assert.ok(result.events.some(item => item.type === "BAKLAVA_ACTIVITY_SMOKE_TARGET_LOCALE" && item.locale === "en"));
  assert.ok(result.events.some(item => item.type === "BAKLAVA_ACTIVITY_SMOKE_PARENT_LOCALE" && item.locale === "en"));
  if (exceptions.length) throw new Error("Browser exceptions: " + JSON.stringify(exceptions));
  process.stdout.write(JSON.stringify({ ok: true, ...result, runtimeExceptions: exceptions.length }, null, 2) + "\n");
} finally {
  socket.close();
}