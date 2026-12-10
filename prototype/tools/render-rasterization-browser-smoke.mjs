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
  const response = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (response.error) throw new Error(response.error.message);
  if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.exception?.description || response.result.exceptionDetails.text);
  return response.result?.result?.value;
};

try {
  await call("Runtime.enable");
  const result = await evaluate(`(async()=>{
    const {rasterizeOversizedRenderSurface,disposeRasterizedRenderSurfaces}=await import('/modules/render-surface-rasterizer.js?smoke='+Date.now());
    let mini='ok';try{const blob=new Blob(['<svg xmlns="http://www.w3.org/2000/svg" xmlns:xhtml="http://www.w3.org/1999/xhtml" width="100" height="40"><foreignObject width="100" height="40"><div xmlns="http://www.w3.org/1999/xhtml">Hi</div></foreignObject></svg>'],{type:'image/svg+xml'});const u=URL.createObjectURL(blob),im=new Image();im.src=u;await im.decode();const c=document.createElement('canvas');c.width=100;c.height=40;c.getContext('2d').drawImage(im,0,0);await new Promise((ok,no)=>c.toBlob(b=>b?ok(b):no(Error('no blob'))));URL.revokeObjectURL(u)}catch(e){mini=String(e)}
    const host=document.createElement('div');host.style.cssText='position:fixed;top:0;left:0;width:640px;height:720px;z-index:2147483647;';
    const root=document.createElement('div');
    root.dataset.renderNodePath='0';
    root.style.cssText='width:640px;height:720px;overflow:hidden;display:grid;grid-template-rows:repeat(80,9px);background:#fff;color:#222;font:12px sans-serif;';
    const tree={kind:'component',component:'Column',props:{className:'smoke'},children:[]};
    let targetButton=null;
    for(let i=0;i<80;i++){
      const body=('A repeated but detailed application row with description, state and metadata. ').repeat(7)+' record-'+i;
      tree.children.push({kind:'component',component:'Card',props:{title:'Entry '+i,body,subtitle:'Running • local',privateMetadata:'meta-data-'.repeat(900)},children:[{kind:'component',component:'Text',props:{value:body},children:[]}]});
      const row=document.createElement('div');
      row.dataset.renderNodePath='0.'+i;
      row.style.cssText='height:9px;min-height:0;overflow:hidden;display:flex;align-items:center;border-bottom:1px solid #ddd;background:'+(i%2?'#f7f7f7':'#fff')+';';
      const text=document.createElement('span');text.textContent=body;text.style.cssText='white-space:nowrap;overflow:hidden;flex:1;';
      const detail=document.createElement('span');detail.textContent='STATE READY';detail.style.cssText='width:80px;color:#245;';
      const button=document.createElement('button');button.textContent='Open';button.style.cssText='height:8px;font-size:7px;';
      row.append(text,detail,button);root.append(row);
      if(i===0)targetButton=button;
    }
    host.append(root);document.body.append(host);
    const stats=await rasterizeOversizedRenderSurface(root,tree,{documentRef:document});
    const classApplied=root.classList.contains('baklava-rasterized-surface');
    const opacity=getComputedStyle(root.firstElementChild).opacity;
    let clicked=0;targetButton.addEventListener('click',()=>clicked++);
    const buttonRect=targetButton.getBoundingClientRect();
    const hit=document.elementFromPoint(buttonRect.left+buttonRect.width/2,buttonRect.top+buttonRect.height/2);
    const hitTestPassed=hit===targetButton||targetButton.contains(hit);
    if(hitTestPassed){hit.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:buttonRect.left+buttonRect.width/2,clientY:buttonRect.top+buttonRect.height/2,pointerId:1}));
      hit.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:buttonRect.left+buttonRect.width/2,clientY:buttonRect.top+buttonRect.height/2,pointerId:1}));
      hit.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:buttonRect.left+buttonRect.width/2,clientY:buttonRect.top+buttonRect.height/2}));}
    await new Promise(resolve=>setTimeout(resolve,150));
    const backgroundBefore=root.style.backgroundImage;
    const animationStyle=document.createElement('style');animationStyle.textContent='@keyframes baklava-raster-smoke {from{background-color:#123456}to{background-color:#fedcba}}';document.head.append(animationStyle);
    root.children[10].style.animation='baklava-raster-smoke 1000ms linear infinite alternate';
    await new Promise(resolve=>setTimeout(resolve,420));
    const backgroundAfterAnimation=root.style.backgroundImage;
    root.children[30].querySelector('span').textContent='DYNAMIC UPDATE — '+('new state '.repeat(20));
    await new Promise(resolve=>setTimeout(resolve,420));
    const backgroundAfter=root.style.backgroundImage;
    const result={stats,classApplied,opacity,clicked,hitTestPassed,animationFrameChanged:backgroundBefore!==backgroundAfterAnimation,backgroundChanged:backgroundAfterAnimation!==backgroundAfter,animatedStateCount:root.getAnimations({subtree:true}).length,
      pointerEvents:getComputedStyle(targetButton).pointerEvents,childCount:root.children.length};
    disposeRasterizedRenderSurfaces(root);
    result.restored=!root.classList.contains('baklava-rasterized-surface')&&getComputedStyle(root.firstElementChild).opacity!=='0';
    host.remove();animationStyle.remove();
    return result;
  })()`);
  if (!result?.classApplied || result?.stats?.rasterizedNodes !== 1 || result?.clicked !== 1 ||
      result?.opacity !== "0" || !result?.hitTestPassed || result?.pointerEvents === "none" || !result?.animationFrameChanged || !result?.backgroundChanged || !result?.restored) {
    throw new Error("Adaptive render rasterization assertions failed: " + JSON.stringify(result));
  }
  console.log("RENDER_RASTERIZATION_BROWSER_SMOKE_OK " + JSON.stringify(result));
} finally {
  socket.close();
}
