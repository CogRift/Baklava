export async function startNetworkService({core,session}){
  await core.kernel.router.attach(session,"system.network",{
    async process(request,context){
      const caller=context?.session;
      switch(request?.action){
        case "request":
          if(!caller)throw new Error("Missing caller session");
          return core.network.request(caller,request.url,request.options||{});
        case "status": return core.network.status();
        case "attach":
          if(!caller)throw new Error("Missing caller session");
          return core.network.attachHandler(caller,request.handler,request.options||{});
        case "detach":
          if(!caller)throw new Error("Missing caller session");
          return core.network.detachHandler(caller,request.handlerId);
        default:{const error=new Error("Unknown network-service request");error.code="EINVAL";throw error;}
      }
    }
  });
  return async () => { try { await core.kernel.router.detach(session, "system.network"); } catch {} };
}
