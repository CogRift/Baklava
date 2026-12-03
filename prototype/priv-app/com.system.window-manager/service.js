export async function startWindowManagerService({core,session,windows}){
  if (!windows) throw new TypeError("Privileged WindowManager instance is required");
  await core.kernel.router.attach(session,"system.window-manager",{
    async process(request){
      switch(request?.action){
        case "list": return windows.list();
        case "focus": return {focused:windows.focus(request.windowId)};
        case "close": return {closed:await windows.close(request.windowId)};
        case "launch": return {windowId:windows.launch(request.appId,request.options||{})};
        default:{const error=new Error("Unknown window-manager request");error.code="EINVAL";throw error;}
      }
    }
  });
  return async () => { try { await core.kernel.router.detach(session, "system.window-manager"); } catch {} };
}
