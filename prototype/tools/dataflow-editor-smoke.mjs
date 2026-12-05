const cdp = "http://127.0.0.1:9227";
const browserUrl = "http://127.0.0.1:8765/";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const tabs = await (await fetch(cdp + "/json/list")).json();
const target = tabs.find(item => item.type === "page");
if (!target) throw new Error("No headless Chrome page is available");
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let sequence = 0;
const pending = new Map();
const runtimeErrors = [];
socket.addEventListener("message", event => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.exceptionThrown") runtimeErrors.push(message.params.exceptionDetails.text);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
const call = (method, params = {}) => new Promise(resolve => {
  const id = ++sequence;
  pending.set(id, resolve);
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.result?.exceptionDetails) {
    throw new Error(result.result.exceptionDetails.exception?.description || result.result.exceptionDetails.text);
  }
  return result.result?.result?.value;
};
const clickAt = async (x,y,button="left") => {
  await call("Input.dispatchMouseEvent", { type:"mousePressed", x,y,button,buttons:button==="middle"?4:1,clickCount:1 });
  await call("Input.dispatchMouseEvent", { type:"mouseReleased", x,y,button,buttons:0,clickCount:1 });
};
try {
  await call("Runtime.enable");
  await call("Page.enable");
  await call("Network.enable");
  await call("Network.setCacheDisabled", { cacheDisabled:true });
  await call("Emulation.setDeviceMetricsOverride", { width:1920,height:1200,deviceScaleFactor:1,mobile:false });
  await call("Page.navigate", { url:browserUrl });
  await wait(1800);
  const initial = await evaluate("({ready:document.readyState,launcher:!!document.querySelector('[data-launch=\"com.system.dynarouter.ui\"]')})");
  if (!initial.launcher) throw new Error("Baklava desktop did not boot: "+JSON.stringify(initial));
  await evaluate("document.querySelector('[data-launch=\"com.system.dynarouter.ui\"]').click()");
  for(let i=0;i<30;i++){
    await wait(180);
    const approval=await evaluate("(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Разрешить'&&x.getBoundingClientRect().width>0);if(!b)return null;const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
    if(!approval)break;
    await clickAt(approval.x,approval.y);
  }
  let editorState=null;
  for(let i=0;i<240;i++){
    await wait(250);
    editorState=await evaluate("({editor:!!document.querySelector('.router-graph-editor'),toolbox:document.querySelectorAll('.graph-toolbox-item').length,status:document.querySelector('[data-status]')?.textContent})");
    if(editorState.editor&&editorState.toolbox)break;
  }
  if(!editorState?.editor||!editorState.toolbox)throw new Error("Dataflow editor did not mount: "+JSON.stringify(editorState));
  await evaluate("document.querySelector('.graph-toolbox-item[data-node-type=\"Multi-Execution\"]').click()");
  const container=await evaluate("(()=>{const n=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node[data-node-type=\"Multi-Execution\"]')].at(-1);const inner=n?.querySelector(':scope > .graph-node-inner > .graph-node-inner-canvas');const r=inner?.getBoundingClientRect();return{id:n?.dataset.nodeId,left:n?.style.left,top:n?.style.top,rect:n?.getBoundingClientRect().toJSON(),inner:!!inner,innerRect:r?.toJSON(),visible:!!r&&r.width>0&&r.height>0,expandControl:!!n?.querySelector('.graph-node-inner-open,[data-open-codespace]')}})()");
  if(!container.id||!container.inner||!container.visible||container.expandControl)throw new Error("Multi-Execution is not a permanent inline CodeSpace: "+JSON.stringify(container));
  const header=await evaluate("(()=>{const n=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node[data-node-type=\"Multi-Execution\"]')].at(-1);const r=n.querySelector('.graph-node-header').getBoundingClientRect();const hit=document.elementFromPoint(r.x+50,r.y+20);return{x:r.x+50,y:r.y+20,hit:hit?.className,node:hit?.closest('.graph-node')?.dataset.nodeId}})()");
  await call("Input.dispatchMouseEvent",{type:"mousePressed",x:header.x,y:header.y,button:"left",buttons:1,clickCount:1});
  await call("Input.dispatchMouseEvent",{type:"mouseMoved",x:header.x+70,y:header.y+45,button:"left",buttons:1});
  await call("Input.dispatchMouseEvent",{type:"mouseReleased",x:header.x+70,y:header.y+45,button:"left",buttons:0,clickCount:1});
  await wait(100);
  const dragged=await evaluate("(()=>{const n=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node[data-node-type=\"Multi-Execution\"]')].at(-1);return{left:n.style.left,top:n.style.top,rect:n.getBoundingClientRect().toJSON()}})()");
  if(!(parseFloat(dragged.left)>parseFloat(container.left)+30))throw new Error("Node drag failed or hit-test blocked: "+JSON.stringify({container,header,dragged}));

  const rootBefore=await evaluate("(()=>{const c=document.querySelector('.router-graph-center');const l=document.querySelector('#graph-canvas > .graph-node-layer');return{scrollLeft:c.scrollLeft,scrollTop:c.scrollTop,transform:getComputedStyle(l).transform}})()");
  const center=await evaluate("(()=>{const r=document.querySelector('.router-graph-center').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}})()");
  const pan={x:center.x+center.w-20,y:center.y+center.h-20};
  await call("Input.dispatchMouseEvent",{type:"mousePressed",x:pan.x,y:pan.y,button:"middle",buttons:4});
  await call("Input.dispatchMouseEvent",{type:"mouseMoved",x:pan.x-80,y:pan.y-60,button:"middle",buttons:4});
  await call("Input.dispatchMouseEvent",{type:"mouseReleased",x:pan.x-80,y:pan.y-60,button:"middle",buttons:0});
  await call("Input.dispatchMouseEvent",{type:"mouseWheel",x:center.x+center.w/2,y:center.y+center.h/2,deltaX:0,deltaY:-120,modifiers:2});
  await evaluate("document.querySelector('.router-graph-center').dispatchEvent(new WheelEvent('wheel',{deltaY:-120,ctrlKey:true,bubbles:true,cancelable:true}))");
  await wait(120);
  const rootAfter=await evaluate("(()=>{const c=document.querySelector('.router-graph-center');const l=document.querySelector('#graph-canvas > .graph-node-layer');return{scrollLeft:c.scrollLeft,scrollTop:c.scrollTop,transform:getComputedStyle(l).transform}})()");
  const rootPan=rootAfter.scrollLeft!==rootBefore.scrollLeft||rootAfter.scrollTop!==rootBefore.scrollTop;
  const rootZoom=rootAfter.transform!==rootBefore.transform;
  if(!rootPan||!rootZoom)throw new Error("Root pan/zoom did not respond: "+JSON.stringify({rootBefore,rootAfter,rootPan,rootZoom}));

  await evaluate("document.querySelector('#graph-canvas > .graph-node-layer > .graph-node[data-node-type=\"Multi-Execution\"]:last-child').click()");
  const addInner = "document.querySelector('.graph-toolbox-item[data-node-type=\"Network.Request\"]').click()";
  await evaluate(addInner);
  await evaluate(addInner);
  await evaluate(addInner);
  const beforeUndo=await evaluate("(()=>{const c=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node')].filter(n=>n.dataset.nodeType==='Multi-Execution').at(-1);return c.querySelectorAll('.graph-node-inner-surface > .graph-node-layer > .graph-node[data-node-type=\"Network.Request\"]').length})()");
  await evaluate("document.querySelector('[data-action=\"undo\"]').click()");
  const afterUndo=await evaluate("(()=>{const c=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node')].filter(n=>n.dataset.nodeType==='Multi-Execution').at(-1);return c.querySelectorAll('.graph-node-inner-surface > .graph-node-layer > .graph-node[data-node-type=\"Network.Request\"]').length})()");
  await evaluate("document.querySelector('[data-action=\"redo\"]').click()");
  const afterRedo=await evaluate("(()=>{const c=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node')].filter(n=>n.dataset.nodeType==='Multi-Execution').at(-1);return c.querySelectorAll('.graph-node-inner-surface > .graph-node-layer > .graph-node[data-node-type=\"Network.Request\"]').length})()");
  const history=await evaluate("({beforeUndo:"+beforeUndo+",afterUndo:"+afterUndo+",afterRedo:"+afterRedo+",undoEnabled:!document.querySelector('[data-action=\"undo\"]').disabled,redoEnabled:!document.querySelector('[data-action=\"redo\"]').disabled})");
  if(beforeUndo!==3||afterUndo!==2||afterRedo!==3)throw new Error("Nested CodeSpace Undo/Redo did not restore recursive graph snapshots: "+JSON.stringify(history));
  const nested=await evaluate("(()=>{const c=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node[data-node-type=\"Multi-Execution\"]')].at(-1);const v=c.querySelector('.graph-node-inner-canvas');const s=c.querySelector('.graph-node-inner-surface');const ns=[...s.querySelectorAll(':scope > .graph-node-layer > .graph-node[data-node-type=\"Network.Request\"]')].slice(-3);ns.forEach((n,i)=>{n.style.left=(40+i*260)+'px';n.style.top='100px'});v.scrollLeft=0;const center=e=>{const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}};const port=(n,cl)=>n.querySelector('.'+cl+'[data-port-index=\"0\"]');return{count:ns.length,container:c.getBoundingClientRect().toJSON(),viewport:v.getBoundingClientRect().toJSON(),surface:s.getBoundingClientRect().toJSON(),scroll:{x:v.scrollLeft,y:v.scrollTop},nodes:ns.map(n=>({id:n.dataset.nodeId,left:n.style.left,top:n.style.top,rect:n.getBoundingClientRect().toJSON()})),source:center(port(ns[0],'graph-port-output')),fanInSource:center(port(ns[1],'graph-port-output')),targets:ns.slice(1).map(n=>center(port(n,'graph-port-input'))),scale:getComputedStyle(s.querySelector('.graph-node-layer')).transform}})()");
  if(nested.count!==3)throw new Error("Nodes were not inserted into the container childrenGraph: "+JSON.stringify(nested));
  const nestedViewportPoint=await evaluate("(()=>{const v=[...document.querySelectorAll('.graph-node-inner-canvas')].at(-1);const r=v.getBoundingClientRect();const x=r.left+200,y=r.top+350;const el=document.elementFromPoint(x,y);return el?.closest('.graph-node-inner-canvas')===v&&el.closest('.graph-node')===v.closest('.graph-node')?{x,y,hit:el.className}:null})()")
  if(!nestedViewportPoint)throw new Error("No interactive blank area found in nested viewport: "+JSON.stringify(nested));
  const nestedPanBefore=await evaluate("(()=>{const v=[...document.querySelectorAll('.graph-node-inner-canvas')].at(-1);return{x:v.scrollLeft,y:v.scrollTop,root:getComputedStyle(document.querySelector('#graph-canvas > .graph-node-layer')).transform,local:getComputedStyle(v.querySelector('.graph-node-inner-surface > .graph-node-layer')).transform}})()");
  await call("Input.dispatchMouseEvent",{type:"mousePressed",x:nestedViewportPoint.x,y:nestedViewportPoint.y,button:"middle",buttons:4});
  await call("Input.dispatchMouseEvent",{type:"mouseMoved",x:nestedViewportPoint.x-50,y:nestedViewportPoint.y,button:"middle",buttons:4});
  await call("Input.dispatchMouseEvent",{type:"mouseReleased",x:nestedViewportPoint.x-50,y:nestedViewportPoint.y,button:"middle",buttons:0});
  await wait(60);
  const nestedPanOnly=await evaluate("(()=>{const v=[...document.querySelectorAll('.graph-node-inner-canvas')].at(-1);return{x:v.scrollLeft,y:v.scrollTop,root:getComputedStyle(document.querySelector('#graph-canvas > .graph-node-layer')).transform,local:getComputedStyle(v.querySelector('.graph-node-inner-surface > .graph-node-layer')).transform}})()");
  if(nestedPanOnly.x===nestedPanBefore.x||nestedPanOnly.root!==nestedPanBefore.root) {
    throw new Error("Nested middle-drag pan is not independent: "+JSON.stringify({nestedViewportPoint,nestedPanBefore,nestedPanOnly}));
  }
  await evaluate("(()=>{const v=[...document.querySelectorAll('.graph-node-inner-canvas')].at(-1);const r=v.getBoundingClientRect();const e=new WheelEvent('wheel',{deltaY:100,ctrlKey:true,clientX:r.left+200,clientY:r.top+350,bubbles:true,cancelable:true});v.dispatchEvent(e);})()");
  await wait(100);
  const nestedPanZoomAfter=await evaluate("(()=>{const v=[...document.querySelectorAll('.graph-node-inner-canvas')].at(-1);return{x:v.scrollLeft,y:v.scrollTop,root:getComputedStyle(document.querySelector('#graph-canvas > .graph-node-layer')).transform,local:getComputedStyle(v.querySelector('.graph-node-inner-surface > .graph-node-layer')).transform}})()");
  if(nestedPanZoomAfter.local===nestedPanOnly.local||nestedPanZoomAfter.root!==nestedPanBefore.root) {
    throw new Error("Nested Ctrl+wheel zoom is not independent: "+JSON.stringify({nestedPanBefore,nestedPanOnly,nestedPanZoomAfter}));
  }
  const refreshed=await evaluate("(()=>{const c=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node')].filter(n=>n.dataset.nodeType==='Multi-Execution').at(-1);const s=c.querySelector('.graph-node-inner-surface');const ns=[...s.querySelectorAll(':scope > .graph-node-layer > .graph-node')].filter(n=>n.dataset.nodeType==='Network.Request').slice(-3);const center=e=>{const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}};const port=(n,cl)=>[...n.querySelectorAll('.'+cl)].find(p=>p.dataset.portIndex==='0');return{source:center(port(ns[0],'graph-port-output')),fanInSource:center(port(ns[1],'graph-port-output')),targets:ns.slice(1).map(n=>center(port(n,'graph-port-input')))}})()");
  nested.source=refreshed.source;nested.fanInSource=refreshed.fanInSource;nested.targets=refreshed.targets;
  const countEdges=()=>evaluate("document.querySelectorAll('#graph-canvas .graph-node-inner-surface path.graph-edge:not(.is-preview)').length");
  const beforeEdges=await countEdges();
  const connect=async(from,to)=>{
    const targetInfo=await evaluate("(()=>{const p=document.elementFromPoint("+to.x+","+to.y+");return{cls:p?.className,node:p?.dataset?.nodeId,direction:p?.dataset?.portDirection,isInput:!!p?.closest('.graph-port-input')}})()");
    if(!targetInfo.isInput)throw new Error("Input port is not hit-testable: "+JSON.stringify({to,targetInfo,nested}));
    await call("Input.dispatchMouseEvent",{type:"mousePressed",x:from.x,y:from.y,button:"left",buttons:1,clickCount:1});
    await call("Input.dispatchMouseEvent",{type:"mouseMoved",x:to.x,y:to.y,button:"left",buttons:1});
    await call("Input.dispatchMouseEvent",{type:"mouseReleased",x:to.x,y:to.y,button:"left",buttons:0,clickCount:1});
    await wait(100);
  };
  await connect(nested.source,nested.targets[0]);
  const afterFirst=await countEdges();
  await connect(nested.source,nested.targets[1]);
  const afterFanOut=await countEdges();
  if(afterFanOut!==beforeEdges+2)throw new Error("Nested fan-out failed: "+JSON.stringify({beforeEdges,afterFirst,afterFanOut,nested}));
  await connect(nested.fanInSource,nested.targets[1]);
  const afterFanIn=await countEdges();
  if(afterFanIn!==beforeEdges+3)throw new Error("Nested fan-in failed: "+JSON.stringify({beforeEdges,afterFanOut,afterFanIn,nested}));

  const geometry=await evaluate("(()=>{const c=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node[data-node-type=\"Multi-Execution\"]')].at(-1);const v=c.querySelector('.graph-node-inner-canvas');const s=c.querySelector('.graph-node-inner-surface');const ns=[...s.querySelectorAll(':scope > .graph-node-layer > .graph-node[data-node-type=\"Network.Request\"]')].slice(-3);const path=s.querySelector('path.graph-edge:not(.is-preview)');const d=path?.getAttribute('d')||'';const m=d.match(/^M\\s*([-\\d.]+)\\s+([-\\d.]+).*?,\\s*([-\\d.]+)\\s+([-\\d.]+)$/);const matrix=getComputedStyle(s.querySelector('.graph-node-layer')).transform.match(/matrix\\(([-\\d.]+)/);const scale=Number(matrix?.[1]||1);const point=(n,sel)=>{const r=n.querySelector(sel).getBoundingClientRect();const vr=v.getBoundingClientRect();return{x:((r.x+r.width/2-vr.x)*(v.clientWidth/(vr.width||v.clientWidth))+v.scrollLeft)/scale,y:((r.y+r.height/2-vr.y)*(v.clientHeight/(vr.height||v.clientHeight))+v.scrollTop)/scale}};return{d,start:m?{x:+m[1],y:+m[2]}:null,end:m?{x:+m[3],y:+m[4]}:null,expectedStart:point(ns[0],'.graph-port-output[data-port-index=\"0\"]'),expectedEnd:point(ns[1],'.graph-port-input[data-port-index=\"0\"]'),scale}})()");
  if(!geometry.start||Math.abs(geometry.start.x-geometry.expectedStart.x)>2||Math.abs(geometry.start.y-geometry.expectedStart.y)>2||Math.abs(geometry.end.x-geometry.expectedEnd.x)>2||Math.abs(geometry.end.y-geometry.expectedEnd.y)>2) {
    throw new Error("SVG anchors do not equal port centres: "+JSON.stringify(geometry));
  }
  await evaluate("document.querySelector('#graph-canvas .graph-node-inner-surface path.graph-edge:not(.is-preview)')?.dispatchEvent(new MouseEvent('click',{bubbles:true}))");
  await wait(80);
  const afterDelete=await countEdges();
  if(afterDelete!==beforeEdges+2)throw new Error("Wire delete did not remove one edge");
  const compileState=await evaluate("({state:document.querySelector('[data-status]')?.dataset.compileState,status:document.querySelector('[data-status]')?.textContent,disabled:document.querySelector('[data-action=\"apply\"]')?.disabled})");
  if(compileState.state==="error")throw new Error("Compiler rejected exported graph: "+JSON.stringify(compileState));
  await evaluate("document.querySelector('[data-action=\"apply\"]').click()");
  let applyStatus=null;
  for(let i=0;i<240;i++){
    await wait(250);
    applyStatus=await evaluate("({status:document.querySelector('[data-status]')?.textContent,disabled:document.querySelector('[data-action=\"apply\"]')?.disabled,generation:document.querySelector('[data-status]')?.textContent.split('поколение ').pop()||null})");
    if(applyStatus.status?.startsWith("Сохранено")||applyStatus.status?.includes("Применено и сохранено")||applyStatus.status?.includes("Ошибка"))break;
  }
  if(!(applyStatus.status?.startsWith("Сохранено")||applyStatus.status?.includes("Применено и сохранено")))throw new Error("Kernel did not confirm VisualGraph commit: "+JSON.stringify({compileState,applyStatus}));

  // Remove the smoke-created container so repeated verification never pollutes the user's graph.
  const testNodeRemoved=await evaluate("(()=>{const n=[...document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node')].find(item=>item.dataset.nodeId==="+JSON.stringify(container.id)+");if(!n)return false;n.click();const remove=document.querySelector('.graph-inspector-delete');if(!remove)return false;remove.click();return true})()");
  if(!testNodeRemoved)throw new Error("Could not remove the smoke-created Multi-Execution node after commit");
  await evaluate("document.querySelector('[data-action=\"apply\"]').click()");
  let cleanupStatus=null;
  for(let i=0;i<240;i++){
    await wait(250);
    cleanupStatus=await evaluate("({status:document.querySelector('[data-status]')?.textContent,generation:document.querySelector('[data-status]')?.textContent.match(/поколение\s+(\d+)/)?.[1]||null})");
    if(cleanupStatus.status?.startsWith("Сохранено")||cleanupStatus.status?.includes("Применено и сохранено")||cleanupStatus.status?.includes("Ошибка"))break;
  }
  if(!(cleanupStatus.status?.startsWith("Сохранено")||cleanupStatus.status?.includes("Применено и сохранено")))throw new Error("Kernel did not confirm smoke cleanup commit: "+JSON.stringify(cleanupStatus));
  const finalGraph=await evaluate("({testContainers:document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node[data-node-type=\"Multi-Execution\"]').length,nodes:document.querySelectorAll('#graph-canvas > .graph-node-layer > .graph-node').length})");
  if(finalGraph.testContainers!==0)throw new Error("Smoke left test Multi-Execution nodes in the user's graph: "+JSON.stringify(finalGraph));
  if(runtimeErrors.length)throw new Error("Browser runtime errors: "+JSON.stringify(runtimeErrors));
  console.log(JSON.stringify({status:"PASS",container,dragged,history,rootPanZoom:{before:rootBefore,after:rootAfter},nested:{count:nested.count,viewport:nested.viewport,panBefore:nestedPanBefore,panAfter:nestedPanOnly,zoomAfter:nestedPanZoomAfter},fanOut:{before:beforeEdges,afterFirst,afterFanOut},fanIn:afterFanIn,geometry,afterDelete,compileState,applyStatus,cleanupStatus,finalGraph,runtimeErrors},null,2));
} finally {
  socket.close();
}
