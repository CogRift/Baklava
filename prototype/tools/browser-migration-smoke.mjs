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
      url: details.url || details.stackTrace?.callFrames?.[0]?.url || null,
      lineNumber: details.lineNumber,
      columnNumber: details.columnNumber,
      stack: details.stackTrace?.callFrames?.slice(0, 5) || []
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
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (response.error) throw new Error(response.error.message);
  if (response.result?.exceptionDetails) {
    throw new Error(response.result.exceptionDetails.exception?.description || response.result.exceptionDetails.text);
  }
  return response.result?.result?.value;
};

try {
  await call("Runtime.enable");
  await call("Page.enable");
  const database = "baklava-migration-smoke-" + randomUUID().replaceAll("-", "");
  const nonce = randomUUID().replaceAll("-", "");
  const first = await evaluate(`(async()=>{
    const {IndexedDbDurableStateStore}=await import('/modules/durable-state-store.js?smoke=${nonce}-a');
    const {KernelMigrationRunner}=await import('/modules/kernel-migration-runner.js?smoke=${nonce}-a');
    const {sha256Hex}=await import('/modules/checksum-cache.js?smoke=${nonce}-a');
    const a=new IndexedDbDurableStateStore({dbName:'${database}',version:3});
    const b=new IndexedDbDurableStateStore({dbName:'${database}',version:3});
    const lease=await a.acquireLease('migrations/locks/probe');
    let contention='unexpected-success';
    try { await b.acquireLease('migrations/locks/probe'); }
    catch (error) { contention=error.code; }
    await lease.renew();
    await lease.release();
    const next=await b.acquireLease('migrations/locks/probe');
    await next.release();
    const runner=new KernelMigrationRunner({storage:a,cryptoProvider:crypto,verifyScript:async()=>true,authorize:async()=>true});
    await runner.registerRoot({},'kernel',{schemaVersion:1,initialState:{marker:'before-reload'}});
    const source='browser migration smoke ${nonce}';
    await runner.registerMigration({}, {id:'browser-smoke',root:'kernel',from:1,to:2,path:'/sys/migrations/1_to_2.js',source,sha256:await sha256Hex(new TextEncoder().encode(source)),signature:'trusted-test',steps:[{id:'advance-marker',run:()=>[{type:'put',key:'marker',value:'after-reload'}]}]});
    const migration=await runner.migrate({},'kernel',2);
    const key=await a.getOrCreateCryptoKey('security/migration-snapshot-hmac-v1',crypto);
    const value=await a.get('roots/kernel/data/marker');
    await a.close(); await b.close();
    return {contention,migration,value,keyExtractable:key.extractable};
  })()`);
  if (first?.contention !== "EBUSY" || first?.value !== "after-reload" || first?.keyExtractable !== false) {
    throw new Error("IndexedDB lease/migration pre-reload assertions failed: " + JSON.stringify(first));
  }

  await call("Page.reload", { ignoreCache: true });
  await new Promise(resolve => setTimeout(resolve, 1200));
  const second = await evaluate(`(async()=>{
    const {IndexedDbDurableStateStore}=await import('/modules/durable-state-store.js?smoke=${nonce}-b');
    const {KernelMigrationRunner}=await import('/modules/kernel-migration-runner.js?smoke=${nonce}-b');
    const store=new IndexedDbDurableStateStore({dbName:'${database}',version:3});
    const runner=new KernelMigrationRunner({storage:store,cryptoProvider:crypto,verifyScript:async()=>true,authorize:async()=>true});
    const status=await runner.status('kernel');
    const key=await store.getOrCreateCryptoKey('security/migration-snapshot-hmac-v1',crypto);
    const rollback=await runner.rollback({},'kernel',1,2);
    const result={status,keyExtractable:key.extractable,rollback,schemaVersion:await store.get('roots/kernel/schema_version'),marker:await store.get('roots/kernel/data/marker')};
    await store.clear(); await store.close();
    await new Promise((resolve,reject)=>{const request=indexedDB.deleteDatabase('${database}');request.onsuccess=resolve;request.onerror=()=>reject(request.error);request.onblocked=()=>reject(new Error('Smoke database deletion was blocked'));});
    return result;
  })()`);
  if (second?.schemaVersion !== 1 || second?.marker !== "before-reload" || second?.keyExtractable !== false) {
    throw new Error("IndexedDB reload/rollback assertions failed: " + JSON.stringify(second));
  }

  const appDatabase = database + "-app-registry";
  const appFirst = await evaluate(`(async()=>{
    const {createPrototypeEnvironment}=await import('/bootstrap.js?app-smoke=${nonce}-a');
    const {createDemoBap}=await import('/modules/system-installer.js?app-smoke=${nonce}-a');
    const {IndexedDbDurableStateStore}=await import('/modules/durable-state-store.js?app-smoke=${nonce}-a');
    const store=new IndexedDbDurableStateStore({dbName:'${appDatabase}',version:3});
    const env=createPrototypeEnvironment({documentRef:null,durableStateStore:store});
    await env.ready;
    const packageFile=await createDemoBap(env.systemServices);
    const installed=await env.core.installer.install(packageFile,true,{
      mode:'isolation',distribution:'user',ownerUid:'smoke-user'
    });
    await env.systemServices.setAppPermission('demo.speaker','audio.out.speaker',true,{path:'speaker'},'smoke-user');
    await env.systemServices.setAppPermission('demo.speaker','files.user.read',true,{path:'app-data',mode:'read'},'smoke-user');
    await env.systemServices.setAppPermission('demo.speaker','files.user.write',true,{path:'app-data',mode:'write'},'smoke-user');
    const appLease=await store.acquireLease('smoke/locks/app');
    const userLease=await store.acquireLease('smoke/locks/user');
    await store.commitWithLeases([appLease,userLease],[
      {type:'put',key:'smoke/multi-lease/a',value:{owner:'app'}},
      {type:'put',key:'smoke/multi-lease/b',value:{owner:'user'}}
    ]);
    await appLease.release(); await userLease.release();
    const multiLeaseCommitted=(await store.get('smoke/multi-lease/a'))?.owner==='app' &&
      (await store.get('smoke/multi-lease/b'))?.owner==='user';
    const session=env.kernel.createSession({appId:'demo.speaker',uid:'smoke-user',packageDistribution:'user',sandboxMode:'standard'});
    await env.core.fs.mkdir(session,'profiles');
    await env.core.fs.writeFile(session,'profiles/settings.json',JSON.stringify({theme:'dark',generation:7}));
    await env.core.fs.symlink(session,'settings.json','profiles/current');
    await env.core.fs.mkfifo(session,'ipc.pipe');
    const fsync=await env.core.fs.fsync(session,'profiles/settings.json');
    const updatePackage=await createDemoBap(env.systemServices,{
      id:'demo.speaker',name:'Speaker Demo Updated',version:'2.0.0',
      requested:['files.user.read','files.user.write','ui.design'],
      dataMigration:{fromVersion:'1.0.0',toVersion:'2.0.0',operations:[
        {op:'copy',from:'profiles/settings.json',to:'profiles/settings.v2.json'}
      ]}
    });
    const updated=await env.core.installer.update(updatePackage,true,'smoke-user','user');
    await env.kernel.flushAuditJournal();
    const auditBeforeReload=env.kernel.auditJournalStatus;
    const registryKey=await store.getOrCreateCryptoKey('security/app-registry-hmac-v1',crypto);
    const grantKey=await store.getOrCreateCryptoKey('security/permission-grant-hmac-v1',crypto);
    await store.close();
    return {id:installed.id,version:installed.version,updatedVersion:updated.version,registryKeyExtractable:registryKey.extractable,grantKeyExtractable:grantKey.extractable,fsync,fsNodes:(await store.list('fs/users/smoke-user/user/smoke-user/demo.speaker/')).length,multiLeaseCommitted,auditBeforeReload};
  })()`);
  await call("Page.reload", { ignoreCache: true });
  await new Promise(resolve => setTimeout(resolve, 1200));
  const appSecond = await evaluate(`(async()=>{
    const {createPrototypeEnvironment}=await import('/bootstrap.js?app-smoke=${nonce}-b');
    const {IndexedDbDurableStateStore}=await import('/modules/durable-state-store.js?app-smoke=${nonce}-b');
    const store=new IndexedDbDurableStateStore({dbName:'${appDatabase}',version:3});
    const env=createPrototypeEnvironment({documentRef:null,durableStateStore:store});
    await env.ready;
    const apps=env.systemServices.listInstalledApps('smoke-user');
    const entry=apps.length===1?await env.systemServices.readInstalledEntry(apps[0].id,apps[0].entry,'smoke-user','user'):null;
    if(apps.length!==1||apps[0].id!=='demo.speaker'||!entry?.includes('Hello from a .bap')) throw new Error('Persistent BAP registry did not recover: '+JSON.stringify(apps));
    const session=env.kernel.createSession({appId:'demo.speaker',uid:'smoke-user',packageDistribution:'user',sandboxMode:'standard'});
    const speakerGrantAfterUpdate=env.kernel.hasGrant(session,'audio.out.speaker',{path:'speaker'});
    const newCapabilityAutoGranted=env.kernel.hasGrant(session,'ui.design');
    const grantRestored=env.kernel.hasGrant(session,'files.user.read',{path:'app-data',mode:'read'});
    const checked=async(label,operation)=>{try{return await operation();}catch(error){throw new Error(label+': '+(error?.code||'')+' '+(error?.message||String(error)));}};
    const fileValue=JSON.parse(new TextDecoder().decode(await checked('read settings.json',()=>env.core.fs.readFile(session,'profiles/settings.json'))));
    const migratedFile=JSON.parse(new TextDecoder().decode(await checked('read settings.v2.json',()=>env.core.fs.readFile(session,'profiles/settings.v2.json'))));
    const linkValue=JSON.parse(new TextDecoder().decode(await checked('read symlink target',()=>env.core.fs.readFile(session,'profiles/current'))));
    const linkTarget=await checked('readlink current',()=>env.core.fs.readlink(session,'profiles/current'));
    const fifoType=(await checked('lstat fifo',()=>env.core.fs.lstat(session,'ipc.pipe'))).type;
    const directoryType=(await checked('stat profiles directory',()=>env.core.fs.stat(session,'profiles'))).type;
    const grantRevoked=!speakerGrantAfterUpdate && !newCapabilityAutoGranted;
    await env.kernel.flushAuditJournal();
    const auditStatus=env.kernel.auditJournalStatus;
    await env.core.installer.uninstall('demo.speaker','smoke-user','user');
    const remaining=env.systemServices.listInstalledApps('smoke-user').length;
    const fsRecordsAfterUninstall=(await store.list('fs/users/')).length;
    await store.clear(); await store.close();
    // The smoke database name is unique per run. Closing the store is enough;
    // IndexedDB may still have the Kernel's internal connection during teardown.
    return {restored:apps[0].id,version:apps[0].version,entryBytes:entry.length,grantRestored,grantRevoked,fileValue,migratedFile,linkValue,linkTarget,fifoType,directoryType,fsRecordsAfterUninstall,remainingAfterUninstall:remaining,auditStatus};
  })()`);
  if (appFirst?.id !== "demo.speaker" || appFirst?.version !== "1.0.0" || appFirst?.updatedVersion !== "2.0.0" ||
      appFirst?.multiLeaseCommitted !== true || appFirst?.auditBeforeReload?.integrity !== "verified" ||
      appFirst?.registryKeyExtractable !== false || appFirst?.grantKeyExtractable !== false ||
      appSecond?.restored !== "demo.speaker" || appSecond?.version !== "2.0.0" || appSecond?.grantRestored !== true ||
      appSecond?.grantRevoked !== true || appSecond?.remainingAfterUninstall !== 0 ||
      appSecond?.auditStatus?.integrity !== "verified" ||
      appSecond?.migratedFile?.theme !== "dark" || appSecond?.migratedFile?.generation !== 7 ||
      appSecond?.fileValue?.theme !== "dark" || appSecond?.fileValue?.generation !== 7 ||
      appSecond?.linkValue?.theme !== "dark" || appSecond?.linkTarget !== "settings.json" ||
      appSecond?.fifoType !== "fifo" || appSecond?.directoryType !== "directory" ||
      appSecond?.fsRecordsAfterUninstall !== 0) {
    throw new Error("Persistent BAP registry assertions failed: " + JSON.stringify({ appFirst, appSecond }));
  }
  if (exceptions.length) throw new Error("Browser runtime exceptions: " + JSON.stringify(exceptions));
  process.stdout.write(JSON.stringify({ ok: true, beforeReload: first, afterReload: second, appRegistryBeforeReload: appFirst, appRegistryAfterReload: appSecond, runtimeExceptions: exceptions.length }, null, 2) + "\n");
} finally {
  socket.close();
}
