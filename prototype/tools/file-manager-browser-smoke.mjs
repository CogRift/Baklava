import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const cdpUrl = process.env.BAKLAVA_CDP_URL || "http://127.0.0.1:9226/json/list";
const browserUrl = process.env.BAKLAVA_BROWSER_URL || "http://127.0.0.1:8765/";
const response = await fetch(cdpUrl);
if (!response.ok) throw new Error("Chrome DevTools endpoint is unavailable: " + response.status);
const tabs = await response.json();
const target = tabs.find(item => item.type === "page" && item.url.startsWith(browserUrl));
if (!target) throw new Error("Open Baklava in Chrome first: " + browserUrl);

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let nextId = 0;
const pending = new Map();
socket.addEventListener("message", event => {
  const message = JSON.parse(event.data);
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
  const result = await call("Runtime.evaluate", {
    expression, returnByValue: true, awaitPromise: true
  });
  if (result.error) throw new Error(result.error.message);
  if (result.result?.exceptionDetails) {
    throw new Error(result.result.exceptionDetails.exception?.description || result.result.exceptionDetails.text);
  }
  return result.result?.result?.value;
};

try {
  await call("Runtime.enable");
  const nonce = randomUUID().replaceAll("-", "");
  const expression = `(async()=>{
    const nonce=${JSON.stringify(nonce)};
    const [{mount:mountFiles},{mount:mountEditor},{createUxLayoutSurface,normalizeUxLayout}]=await Promise.all([
      import('/test-apps/com.baklava.files/code/main.js?smoke='+nonce),
      import('/test-apps/com.baklava.files/code/editor.js?smoke='+nonce),
      import('/modules/ux-layouts.js?smoke='+nonce)
    ]);
    const encoder=new TextEncoder();
    const decoder=new TextDecoder();
    const makeError=(code,message=code)=>Object.assign(new Error(message),{code});
    const parent=(path)=>{const i=path.lastIndexOf('/');return i<0?'':i===0?'/':path.slice(0,i)};
    const basename=(path)=>path.slice(path.lastIndexOf('/')+1);
    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const until=async(fn,label)=>{for(let i=0;i<200;i++){if(fn())return;await wait(5);}throw new Error('Timed out waiting for '+label+'; debug='+JSON.stringify({root:root?.dataset,rows:root?.querySelectorAll('.files-entry').length,popups:fixture?.popupOpenCalls,closes:fixture?.popupCloseCalls,preview:root?.querySelector('.files-preview')?.innerText}));};
    const makeFileSystem=()=>{
      const directories=new Set(['','home','home/docs','/','/boot']);
      const files=new Map([
        ['home/notes.txt',encoder.encode('first line\\n')],
        ['home/photo.png',new Uint8Array([137,80,78,71,13,10,26,10,1,2,3])],
        ['/boot/system.conf',encoder.encode('kernel=stable\\n') ]
      ]);
      const handles=new Map();
      let nextHandle=0;
      let staleNextList=false;
      let closeReadCalls=0;
      const stat=async(path)=>{
        if(directories.has(path))return {type:'directory',size:0};
        const bytes=files.get(path);
        if(bytes)return {type:'file',size:bytes.byteLength};
        throw makeError('ENOENT','No such file: '+path);
      };
      const children=async(path)=>{
        if(staleNextList){staleNextList=false;throw makeError('ESTALE','Application process or session has been invalidated');}
        if(!directories.has(path))throw makeError('ENOENT');
        const result=[];
        for(const directory of directories){if(directory!==path&&parent(directory)===path)result.push({name:basename(directory),type:'directory'});}
        for(const file of files.keys()){if(parent(file)===path)result.push({name:basename(file),type:'file'});}
        return result.sort((a,b)=>a.name.localeCompare(b.name));
      };
      return {
        files,directories,handles,
        set staleNextList(value){staleNextList=value;},
        get closeReadCalls(){return closeReadCalls;},
        async list(path){return children(path);},
        async stat(path){return stat(path);},
        async lstat(path){return stat(path);},
        async mkdir(path){if(directories.has(path)||files.has(path))throw makeError('EEXIST');if(!directories.has(parent(path)))throw makeError('ENOENT');directories.add(path);return true;},
        async unlink(path){if(!files.delete(path))throw makeError('ENOENT');return true;},
        async rmdir(path){if(!directories.has(path)||path==='')throw makeError('ENOENT');if([...directories].some(item=>item!==path&&parent(item)===path)||[...files.keys()].some(item=>parent(item)===path))throw makeError('ENOTEMPTY');directories.delete(path);return true;},
        async rename(from,to){
          if(files.has(from)){if(files.has(to)||directories.has(to))throw makeError('EEXIST');const bytes=files.get(from);files.delete(from);files.set(to,bytes);return true;}
          if(directories.has(from)){if(directories.has(to)||files.has(to))throw makeError('EEXIST');const moved=[...directories].filter(item=>item===from||item.startsWith(from+'/'));const movedFiles=[...files.keys()].filter(item=>item.startsWith(from+'/'));for(const item of moved)directories.delete(item);for(const item of movedFiles){const bytes=files.get(item);files.delete(item);files.set(to+item.slice(from.length),bytes);}for(const item of moved)directories.add(to+item.slice(from.length));return true;}
          throw makeError('ENOENT');
        },
        async beginRead(path){const bytes=files.get(path);if(!bytes)throw makeError('ENOENT');const handle='read-'+(++nextHandle);handles.set(handle,{mode:'read',bytes:bytes.slice(),offset:0});return {handle,size:bytes.byteLength,chunkBytes:7};},
        async readChunk(handle,offset,length){const state=handles.get(handle);if(!state||state.mode!=='read')throw makeError('ESTALE');if(offset!==state.offset)throw makeError('EINVAL');const end=Math.min(state.bytes.length,offset+length);const data=state.bytes.slice(offset,end);state.offset=end;const eof=end===state.bytes.length;if(eof)handles.delete(handle);return {data,offset,nextOffset:end,eof};},
        async closeRead(handle){closeReadCalls++;handles.delete(handle);return {closed:true};},
        async beginWrite(path,size){const handle='write-'+(++nextHandle);handles.set(handle,{mode:'write',path,bytes:new Uint8Array(size),offset:0});return {handle,size,chunkBytes:7};},
        async writeChunk(handle,offset,data){const state=handles.get(handle);if(!state||state.mode!=='write'||offset!==state.offset)throw makeError('EINVAL');state.bytes.set(data,offset);state.offset+=data.byteLength;return {nextOffset:state.offset,bytesWritten:data.byteLength};},
        async commitWrite(handle){const state=handles.get(handle);if(!state||state.mode!=='write'||state.offset!==state.bytes.byteLength)throw makeError('ENODATA');files.set(state.path,state.bytes.slice());handles.delete(handle);return {bytesWritten:state.bytes.length};},
        async abortWrite(handle){handles.delete(handle);return {aborted:true};}
      };
    };
    const makeCore=(fs)=>{
      const designListeners=new Set();
      let dialogCounter=0;
      let popupCloseCalls=0;
      let popupOpenCalls=0;
      const labels={
        'app.title':'Files','app.subtitle':'Baklava personal storage','location.section':'LOCATIONS','location.isolation':'APP DATA ISOLATION',
        'location.home':'Personal files','location.own':'File manager data','location.other':'Application data','location.homeShort':'PERSONAL','location.ownShort':'FILES DATA','location.otherShort':'APPLICATION',
        'other.placeholder':'Application ID','other.open':'Open','toolbar.newFolder':'Folder','toolbar.newFile':'File','toolbar.upload':'Upload','toolbar.download':'Download','toolbar.rename':'Rename','toolbar.copy':'Copy','toolbar.cut':'Cut','toolbar.paste':'Paste','toolbar.delete':'Delete','toolbar.list':'List','toolbar.grid':'Grid','toolbar.refresh':'Refresh',
        'columns.name':'NAME','columns.type':'TYPE','columns.size':'SIZE','search.placeholder':'Search this folder','sort.name':'Name','sort.type':'Type','sort.size':'Size','status.select':'Select a file','status.loading':'Loading','status.empty':'Empty','status.directory':'Folder','status.file':'File','status.link':'Link','status.showing':'Showing','status.denied':'Denied','status.readOnly':'Preview','status.items':'Items',
        'editor.save':'Save','editor.close':'Close','editor.title':'Editor','editor.large':'File too large','editor.binary':'Binary file','editor.overLimit':'Over VFS limit',
        'dialog.createFolder':'New folder','dialog.createFile':'New file','dialog.rename':'Rename','dialog.confirmDelete':'Delete?','dialog.confirmReplace':'Replace?','dialog.ok':'Continue','dialog.cancel':'Cancel','dialog.name':'Name',
        'toast.saved':'Saved','toast.created':'Created','toast.deleted':'Deleted','toast.copied':'Copied','toast.pasted':'Pasted','toast.uploaded':'Uploaded',
        'error.invalidName':'Invalid name','error.generic':'Error','error.directoryAction':'Directory action','error.permission':'Permission denied','error.noSelection':'Select an item','error.sessionInvalidated':'Session invalidated','error.invalidTransfer':'Invalid transfer','error.fileTooLarge':'File too large','error.treeLimit':'Tree limit','error.unsupportedCopy':'Unsupported copy',
        'drop.prompt':'Drop files here','preview.openFolder':'Open folder','preview.openFile':'Open file',
        'activity.editorTitle':'Embedded editor','activity.ready':'Ready','activity.unsaved':'Unsaved','activity.sessionInvalidated':'Session invalidated','activity.invalidPath':'Invalid path'
      };
      let rootSystemWriteAllowed=false;
      const core={
        policy:{async ensure(){return {status:'granted'};},async check(capability){return capability==='files.system.write'&&rootSystemWriteAllowed;}},
        fs,
        i18n:{locale:'en',t:key=>labels[key]||key,subscribe:()=>()=>{}},
        design:{
          onEvent(listener){designListeners.add(listener);return ()=>designListeners.delete(listener);},
          async openDialog(){popupOpenCalls++;const id='popup-'+(++dialogCounter);return {id,async close(){popupCloseCalls++;}};}
        }
      };
      const emit=(type,detail={})=>{for(const listener of [...designListeners])listener({type,trusted:true,...detail});};
      return {core,emit,setRootSystemWriteAllowed(value){rootSystemWriteAllowed=value===true;},get popupOpenCalls(){return popupOpenCalls;},get popupCloseCalls(){return popupCloseCalls;}};
    };
    const fs=makeFileSystem();
    const fixture=makeCore(fs);
    const editorModule={mount:mountEditor};
    let embeddedMounts=0;
    let embeddedDisposals=0;
    const attachUx=(fixture,root)=>{
      const surfaces=new Map();
      const documents=new Map();
      fixture.documents=documents;
      let documentSequence=0;
      fixture.core.documents={
        async open(path,target){
          if(!target||target.appId!=='com.baklava.files'||target.activityId!=='editor'||target.distribution!=='user'||target.ownerUid!=='local')throw new Error('Document target identity was not exact');
          const bytes=fixture.core.fs.files.get(path);
          if(!bytes)throw makeError('ENOENT','Document source not found');
          const documentId='doc-'+(++documentSequence).toString(16).padStart(32,'0');
          documents.set(documentId,{path,original:bytes.slice(),working:null,writeBuffer:null,offset:0});
          return {documentId,size:bytes.byteLength,chunkBytes:12*1024,readOnly:false};
        },
        async readChunk(documentId,offset,length){
          const item=documents.get(documentId);if(!item)throw makeError('ESTALE');
          const bytes=item.working||item.original;const end=Math.min(bytes.byteLength,offset+length);
          return {documentId,size:bytes.byteLength,offset,nextOffset:end,eof:end===bytes.byteLength,data:bytes.slice(offset,end)};
        },
        async status(documentId){const item=documents.get(documentId);if(!item)throw makeError('ESTALE');return {documentId,size:(item.working||item.original).byteLength,dirty:Boolean(item.working)};},
        async beginWrite(documentId,size){const item=documents.get(documentId);if(!item)throw makeError('ESTALE');item.writeBuffer=new Uint8Array(size);item.offset=0;return {size,chunkBytes:12*1024};},
        async writeChunk(documentId,offset,data){const item=documents.get(documentId);if(!item||!item.writeBuffer||offset!==item.offset)throw makeError('EINVAL');item.writeBuffer.set(data,offset);item.offset+=data.byteLength;if(item.offset===item.writeBuffer.byteLength){item.working=item.writeBuffer;item.writeBuffer=null;}return {nextOffset:item.offset,complete:item.working!==null};},
        async abortWrite(documentId){const item=documents.get(documentId);if(item){item.writeBuffer=null;item.offset=0;}return {aborted:true};},
        async reset(documentId){const item=documents.get(documentId);if(!item)throw makeError('ESTALE');item.working=null;item.writeBuffer=null;item.offset=0;return {reset:true};},
        async commit(documentId){const item=documents.get(documentId);if(!item)throw makeError('ESTALE');if(item.working)fixture.core.fs.files.set(item.path,item.working.slice());item.original=(item.working||item.original).slice();item.working=null;return {saved:true,size:item.original.byteLength};},
        async close(documentId){documents.delete(documentId);return {closed:true};}
      };
      const activityBridge={
        async embedActivity(_session,intent,slotId,bounds){
          if(intent.appId!=='com.baklava.files'||intent.activityId!=='editor')throw new Error('Unexpected embedded activity intent');
          const dataKeys=Object.keys(intent.data||{}).sort();
          if(dataKeys.join(',')!=='documentId,name,readOnly,size' && dataKeys.join(',')!=='binary,documentId,name,readOnly,size')throw new Error('Editor intent must contain only an opaque document ID and bounded metadata');
          if(typeof intent.data.documentId!=='string'||intent.data.path!==undefined)throw new Error('Editor received a source path instead of an opaque document ID');
          const slot=root.querySelector('[data-ux-slot="end"]');
          if(!slot)throw new Error('UX editor slot was not created');
          const childRoot=document.createElement('div');childRoot.className='files-editor-test-mount';
          childRoot.style.cssText='position:absolute;inset:0;overflow:auto';slot.append(childRoot);
          let closed=false;let childDispose=()=>{};
          const childCore={...fixture.core,process:{args:{intent:{data:intent.data}}},activities:{async finishActivity(){if(closed)return false;closed=true;await childDispose();childRoot.remove();embeddedDisposals++;return true;}}};
          childDispose=await editorModule.mount(childRoot,{core:childCore});
          embeddedMounts++;
          const surfaceId='files-editor-'+embeddedMounts;
          surfaces.set(surfaceId,async()=>{if(closed)return false;closed=true;await childDispose();childRoot.remove();embeddedDisposals++;return true;});
          return {surfaceId};
        },
        async updateEmbeddedSurface(){return {updated:true};},
        async unembedActivity(_session,surfaceId){const dispose=surfaces.get(surfaceId);if(!dispose)return false;surfaces.delete(surfaceId);return dispose();}
      };
      const layout=createUxLayoutSurface({
        root,
        remoteUx:{resolveLayout:async descriptor=>normalizeUxLayout(descriptor)},
        activities:activityBridge,
        session:{appId:'com.baklava.files',uid:'local',processId:'files-parent'}
      });
      fixture.core.defaults={async get(role){return role==='text-editor'?{appId:'com.baklava.files',activityId:'editor',distribution:'user',ownerUid:'local'}:null;}};
      fixture.core.ux=Object.freeze({...layout,
        async openDialog(...args){return fixture.core.design.openDialog(...args);},
        onEvent(listener){return fixture.core.design.onEvent(listener);}
      });
      return layout;
    };
    const root=document.createElement('div');root.id='baklava-files-browser-smoke';root.style.cssText='position:fixed;left:8px;top:8px;width:900px;height:680px;overflow:auto;z-index:999999;background:#111';document.body.append(root);
    attachUx(fixture,root);
    const appStyles=document.createElement('style');
    appStyles.textContent=await (await fetch('/test-apps/com.baklava.files/assets/style.css')).text();
    document.head.append(appStyles);
    const disposeFiles=await mountFiles(root,{core:fixture.core});
    await until(()=>root.querySelectorAll('.files-entry').length===3,'initial home directory listing');
    const uxRoot=root.querySelector('.baklava-ux-layout[data-template="split.horizontal"]');
    if(!uxRoot||uxRoot.dataset.adaptiveMode!=='horizontal')throw new Error('Desktop Files layout did not start as a horizontal UX split');
    const divider=uxRoot.querySelector('.baklava-ux-divider');
    const ratioBefore=Number(uxRoot.style.getPropertyValue('--ux-ratio'));
    divider.setPointerCapture=()=>{};
    divider.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:71,clientX:300,clientY:100}));
    divider.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId:71,clientX:690,clientY:100}));
    divider.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:71}));
    const ratioAfter=Number(uxRoot.style.getPropertyValue('--ux-ratio'));
    if(!(ratioAfter>ratioBefore))throw new Error('UX split divider did not resize with pointer movement');
    root.style.width='500px';window.dispatchEvent(new Event('resize'));await wait(35);
    if(uxRoot.dataset.adaptiveMode!=='vertical')throw new Error('Narrow Files window did not switch the UX split to vertical');
    const mobileStart=uxRoot.querySelector('[data-ux-slot="start"]');
    const mobileEnd=uxRoot.querySelector('[data-ux-slot="end"]');
    if(getComputedStyle(mobileStart).display==='none'||getComputedStyle(mobileEnd).display!=='none')
      throw new Error('Mobile Files must occupy the full app surface while the editor is closed');
    root.style.width='900px';window.dispatchEvent(new Event('resize'));await wait(35);
    if(uxRoot.dataset.adaptiveMode!=='horizontal')throw new Error('Wide Files window did not restore the horizontal UX split');
    const textRow=root.querySelector('[data-path="home/notes.txt"]');
    textRow.dispatchEvent(new MouseEvent('click',{bubbles:true}));
    textRow.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
    await until(()=>root.querySelector('.files-editor-activity-text'),'embedded editor activity');
    root.style.width='500px';window.dispatchEvent(new Event('resize'));await wait(35);
    const mobileReturn=uxRoot.querySelector('.files-mobile-return');
    if(!uxRoot.classList.contains('is-editor-active')||getComputedStyle(mobileStart).display!=='none'||
        getComputedStyle(mobileEnd).display==='none'||mobileReturn.hidden)
      throw new Error('Mobile editor must occupy the full app surface and expose a return-to-files control');
    root.style.width='900px';window.dispatchEvent(new Event('resize'));await wait(35);
    const textarea=root.querySelector('.files-editor-activity-text');
    if(textarea.value!=='first line\\n')throw new Error('Editor received the wrong file content');
    textarea.value='saved through embedded activity\\n';
    textarea.dispatchEvent(new Event('input',{bubbles:true}));
    root.querySelector('.files-editor-activity [data-action="save"]').click();
    await until(()=>decoder.decode(fs.files.get('home/notes.txt'))==='saved through embedded activity\\n','chunked editor save');
    if(embeddedMounts!==1)throw new Error('Expected exactly one embedded editor activity');
    await wait(50); // embedActivity resolves after the child mount handshake.
    textarea.value='pending unsaved change\\n';
    textarea.dispatchEvent(new Event('input',{bubbles:true}));
    await until(()=>[...fixture.documents.values()].some(item=>item.working && decoder.decode(item.working)==='pending unsaved change\\n'),'live working-copy staging');

    root.querySelector('[data-location="own"]').click();
    await until(()=>fixture.popupOpenCalls===1,'navigation unsaved-editor confirmation');
    fixture.emit('baklava:design-action',{action:'files-dialog-cancel'});
    await until(()=>fixture.popupCloseCalls===1,'cancelled navigation confirmation');
    await wait(25);
    if(embeddedDisposals!==0 || !root.querySelector('.files-editor-activity-text') ||
        root.querySelector('.files-breadcrumbs button')?.textContent!=='Personal files') {
      throw new Error('Cancelling navigation changed the active path or discarded the editor');
    }

    const imageRow=root.querySelector('[data-path="home/photo.png"]');
    imageRow.dispatchEvent(new MouseEvent('click',{bubbles:true}));
    await until(()=>fixture.popupOpenCalls===2,'unsaved-editor confirmation');
    fixture.emit('baklava:design-action',{action:'files-dialog-cancel'});
    await until(()=>fixture.popupCloseCalls===2,'cancelled editor-close confirmation');
    await wait(25);
    if(embeddedDisposals!==0 || !root.querySelector('.files-editor-activity-text')) {
      throw new Error('Cancelling editor close discarded the active embedded screen');
    }
    imageRow.dispatchEvent(new MouseEvent('click',{bubbles:true}));
    await until(()=>fixture.popupOpenCalls===3,'second unsaved-editor confirmation');
    fixture.emit('baklava:design-action',{action:'files-dialog-ok'});
    await until(()=>embeddedDisposals===1,'confirmed editor disposal');
    await wait(25);
    root.style.width='500px';window.dispatchEvent(new Event('resize'));await wait(35);
    if(uxRoot.classList.contains('is-editor-active')||mobileReturn.hidden||
        getComputedStyle(mobileStart).display==='none'||getComputedStyle(mobileEnd).display!=='none') {
      // A hidden return control is expected once the editor has been dismissed.
      if(!mobileReturn.hidden) throw new Error('Mobile return control remained visible after editor close');
      if(getComputedStyle(mobileStart).display==='none'||getComputedStyle(mobileEnd).display!=='none')
        throw new Error('Closing the mobile editor did not restore the full-screen file list');
    }
    root.style.width='900px';window.dispatchEvent(new Event('resize'));await wait(35);
    imageRow.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
    await until(()=>root.querySelector('.files-media-image'),'image preview');

    root.querySelector('[data-action="new-folder"]').click();
    await until(()=>fixture.popupOpenCalls===4,'system Design dialog');
    fixture.emit('baklava:design-change',{fieldKey:'files-dialog-value',value:'smoke-folder'});
    fixture.emit('baklava:design-action',{action:'files-dialog-ok'});
    await until(()=>fs.directories.has('home/smoke-folder'),'new folder creation');
    if(fixture.popupCloseCalls!==4)throw new Error('Normal dialog completion did not close all system popups');

    root.querySelector('[data-ui="search"]').value='smoke-folder';
    root.querySelector('[data-ui="search"]').dispatchEvent(new Event('input',{bubbles:true}));
    if(root.querySelectorAll('.files-entry').length!==1)throw new Error('Current-folder search did not filter the listing');
    root.querySelector('[data-action="view-grid"]').click();
    if(!root.querySelector('[data-ui="entries"]').classList.contains('is-grid'))throw new Error('Grid view did not activate');

    // A Promise-returning policy.check must enable system mutations for Root only.
    fixture.setRootSystemWriteAllowed(true);
    root.querySelector('[data-ui="search"]').value='';
    root.querySelector('[data-ui="search"]').dispatchEvent(new Event('input',{bubbles:true}));
    root.querySelector('[data-location="system"]').click();
    await until(()=>root.querySelector('[data-path="/boot"]'),'Root system root listing');
    if(root.querySelector('[data-action="new-file"]').disabled)throw new Error('Root Files kept system create actions disabled');
    root.querySelector('[data-path="/boot"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
    await until(()=>root.querySelector('[data-path="/boot/system.conf"]'),'Root system file listing');
    const systemFile=root.querySelector('[data-path="/boot/system.conf"]');
    systemFile.dispatchEvent(new MouseEvent('click',{bubbles:true}));
    systemFile.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
    await until(()=>root.querySelector('.files-editor-activity-text'),'Root embedded system editor');
    const rootTextarea=root.querySelector('.files-editor-activity-text');
    const rootSave=root.querySelector('.files-editor-activity [data-action="save"]');
    if(rootSave.hidden||rootTextarea.readOnly)throw new Error('Root editor remained read-only for a system file');
    rootTextarea.value='kernel=custom-root\\n';
    rootTextarea.dispatchEvent(new Event('input',{bubbles:true}));
    rootSave.click();
    await until(()=>decoder.decode(fs.files.get('/boot/system.conf'))==='kernel=custom-root\\n','Root system-file save');

    // Tear down while a system Design dialog is still pending. The app must
    // not call popup.close() through its already-closing session.
    root.querySelector('[data-action="new-file"]').click();
    await until(()=>fixture.popupOpenCalls===5,'second pending system dialog');
    const closeCallsBeforeDispose=fixture.popupCloseCalls;
    await disposeFiles();
    await wait(30);
    if(fixture.popupCloseCalls!==closeCallsBeforeDispose)throw new Error('Activity teardown issued a stale Design popup RPC');
    root.remove();

    // A separate fresh mount verifies the explicit stale-session UI state.
    const fs2=makeFileSystem();
    const fixture2=makeCore(fs2);
    const root2=document.createElement('div');root2.id='baklava-files-stale-smoke';root2.style.cssText='position:fixed;left:8px;top:8px;width:900px;height:680px;overflow:auto;z-index:999999;background:#111';document.body.append(root2);
    attachUx(fixture2,root2);
    const disposeStale=await mountFiles(root2,{core:fixture2.core});
    await until(()=>root2.querySelectorAll('.files-entry').length===3,'second mount initial listing');
    fs2.staleNextList=true;
    root2.querySelector('[data-action="refresh"]').click();
    await until(()=>!root2.querySelector('[data-ui="sessionBanner"]').hidden,'stale-session banner');
    if(!root2.querySelector('[data-ux-slot="start"]')?.classList.contains('is-session-invalid'))throw new Error('Stale Kernel session did not disable the navigation Activity UI');
    await disposeStale();
    root2.remove();
    return {ok:true,embeddedMounts,embeddedDisposals,normalPopupCloses:fixture.popupCloseCalls,
      rootSystemEditorWritable:true,rootSystemFileSaved:true,staleSessionBanner:true,transferHandlesClosed:fs.closeReadCalls+fs2.closeReadCalls};
  })()`;
  const result = await evaluate(expression);
  assert.ok(result?.ok, "file manager browser smoke did not return success");
  console.log(JSON.stringify(result, null, 2));
} finally {
  socket.close();
}
