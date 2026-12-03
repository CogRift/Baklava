export async function startCacheService({core,session}){
  await core.kernel.router.attach(session,"system.cache",{
    async process(request){
      switch(request?.action){
        case "get": return core.cache.get(request.key);
        case "put": return core.cache.put(request.key,request.value);
        case "digest": return core.cache.digest(request.value);
        case "gc": return core.cache.gc();
        case "status": return core.cache.status();
        default:{const error=new Error("Unknown cache request");error.code="EINVAL";throw error;}
      }
    }
  });
  return async () => { try { await core.kernel.router.detach(session, "system.cache"); } catch {} };
}
