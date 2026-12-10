/**
 * Per-application-window input stream. The sandbox iframe boundary confines
 * these Pointer Events to the owning app; this API cannot observe other windows
 * or inject/control input. Consumers receive immutable snapshots, not DOM Events.
 */
export function createInputApi(win, checkPermission){
  const listeners=new Set();
  const active=new Map();
  let enabled=false;
  let disposed=false;
  let previousGesture=null;
  let gestureOrigin=null;
  let lastWheelAt=0;
  const snapshot=()=>Object.freeze(Object.fromEntries([...active].map(([id,p])=>[String(id),Object.freeze({...p})])));
  const centroid=points=>{
    const values=[...points.values()];
    if(!values.length)return {x:0,y:0};
    return {x:values.reduce((n,p)=>n+p.x,0)/values.length,y:values.reduce((n,p)=>n+p.y,0)/values.length};
  };
  const geometry=points=>{
    const values=[...points.values()];
    const center=centroid(points);
    if(values.length<2)return {center,distance:0,angle:0};
    const dx=values[1].x-values[0].x,dy=values[1].y-values[0].y;
    return {center,distance:Math.hypot(dx,dy),angle:Math.atan2(dy,dx)*180/Math.PI};
  };
  const emit=event=>{
    if(!enabled||disposed)return;
    const packet=Object.freeze({...event,pointers:snapshot(),pointerCount:active.size,time:win.performance?.now?.()??Date.now()});
    for(const listener of [...listeners]){try{listener(packet)}catch(error){win.console?.error?.("Input API listener failed",error)}}
  };
  const onDown=event=>{
    active.set(event.pointerId,{id:event.pointerId,type:event.pointerType||"mouse",x:event.clientX,y:event.clientY,
      startX:event.clientX,startY:event.clientY,startedAt:win.performance?.now?.()??Date.now(),button:event.button??0,pressure:event.pressure??0});
    const current=geometry(active);
    if(active.size===2){previousGesture={...current};gestureOrigin={...current};}
    emit({type:"pointerdown",pointerId:event.pointerId,pointerType:event.pointerType||"mouse",
      x:event.clientX,y:event.clientY,button:event.button??0,buttons:event.buttons??0,pressure:event.pressure??0});
    if(active.size===2)emit({type:"gesturestart",gesture:{kind:"transform",center:current.center,scale:1,rotation:0,distance:current.distance,angle:current.angle}});
  };
  const onMove=event=>{
    const old=active.get(event.pointerId);
    if(!old)return;
    const point={...old,x:event.clientX,y:event.clientY,pressure:event.pressure??old.pressure};
    active.set(event.pointerId,point);
    emit({type:"pointermove",pointerId:event.pointerId,pointerType:event.pointerType||old.type,
      x:event.clientX,y:event.clientY,deltaX:event.clientX-old.x,deltaY:event.clientY-old.y,
      totalX:event.clientX-old.startX,totalY:event.clientY-old.startY,pressure:point.pressure});
    if(active.size>=2){
      const current=geometry(active),base=previousGesture||current,origin=gestureOrigin||current;
      const scale=origin.distance>0?current.distance/origin.distance:1;
      let rotation=current.angle-origin.angle;
      while(rotation>180)rotation-=360;while(rotation<-180)rotation+=360;
      const movement={kind:"transform",center:current.center,
        deltaX:current.center.x-base.center.x,deltaY:current.center.y-base.center.y,
        distance:current.distance,angle:current.angle,scale,rotation};
      emit({type:"gesturechange",gesture:movement});
      if(Math.abs(scale-1)>0.001)emit({type:"pinch",center:current.center,scale,distance:current.distance});
      if(Math.abs(rotation)>0.25)emit({type:"rotate",center:current.center,rotation,angle:current.angle});
      previousGesture=current;
    }
  };
  const onUp=(event,cancelled=false)=>{
    const point=active.get(event.pointerId);
    if(!point)return;
    const dx=event.clientX-point.startX,dy=event.clientY-point.startY;
    const elapsed=Math.max(1,(win.performance?.now?.()??Date.now())-(point.startedAt??0));
    const wasGesture=active.size>=2;
    active.delete(event.pointerId);
    emit({type:cancelled?"pointercancel":"pointerup",pointerId:event.pointerId,pointerType:event.pointerType||point.type,
      x:event.clientX,y:event.clientY,deltaX:dx,deltaY:dy});
    if(!cancelled&&!wasGesture&&Math.hypot(dx,dy)>=28){
      emit({type:"swipe",pointerId:event.pointerId,direction:Math.abs(dx)>Math.abs(dy)?(dx<0?"left":"right"):(dy<0?"up":"down"),
        deltaX:dx,deltaY:dy,distance:Math.hypot(dx,dy),duration:elapsed,velocityX:dx/elapsed,velocityY:dy/elapsed});
    }
    if(wasGesture&&active.size<2){emit({type:"gestureend",gesture:{kind:"transform",remainingPointers:active.size}});previousGesture=null;gestureOrigin=null;}
  };
  const onWheel=event=>{
    const now=win.performance?.now?.()??Date.now();
    const elapsed=lastWheelAt?now-lastWheelAt:0;
    lastWheelAt=now;
    emit({type:"wheel",deltaX:event.deltaX,deltaY:event.deltaY,deltaZ:event.deltaZ,deltaMode:event.deltaMode,
      x:event.clientX,y:event.clientY,ctrlKey:event.ctrlKey,metaKey:event.metaKey,shiftKey:event.shiftKey,
      altKey:event.altKey,timeSincePrevious:elapsed});
  };
  const onCancel=event=>onUp(event,true);
  const onBlur=()=>{for(const [id,p] of [...active])onUp({pointerId:id,pointerType:p.type,clientX:p.x,clientY:p.y},true)};
  const attach=()=>{
    if(enabled||disposed)return;
    enabled=true;
    win.addEventListener("pointerdown",onDown,{capture:true,passive:true});
    win.addEventListener("pointermove",onMove,{capture:true,passive:true});
    win.addEventListener("pointerup",onUp,{capture:true,passive:true});
    win.addEventListener("pointercancel",onCancel,{capture:true,passive:true});
    win.addEventListener("wheel",onWheel,{capture:true,passive:true});
    win.addEventListener("blur",onBlur);
  };
  const ready=Promise.resolve().then(checkPermission).then(granted=>{
    if(!granted)throw Object.assign(new Error("Input events permission is not granted"),{code:"EACCES"});
    attach();return true;
  });
  const api=Object.freeze({
    ready,
    get supported(){return Boolean(win.PointerEvent)},
    getState(){return Object.freeze({pointers:snapshot(),pointerCount:active.size})},
    subscribe(handler){
      if(typeof handler!=="function")throw new TypeError("input.subscribe requires a function");
      let live=true;
      const registration=ready.then(()=>{if(live)listeners.add(handler);return live});
      return ()=>{live=false;listeners.delete(handler);void registration};
    },
    dispose(){if(disposed)return;disposed=true;listeners.clear();active.clear();
      win.removeEventListener("pointerdown",onDown,true);win.removeEventListener("pointermove",onMove,true);
      win.removeEventListener("pointerup",onUp,true);win.removeEventListener("pointercancel",onCancel,true);
      win.removeEventListener("wheel",onWheel,true);win.removeEventListener("blur",onBlur)}
  });
  win.addEventListener("pagehide",api.dispose,{once:true});
  return api;
}
