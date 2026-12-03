import { APP_PERMISSIONS, SYSTEM_ONLY_PERMISSIONS, createPermissionScope } from "./permissions.js";
const PERMISSIONS = APP_PERMISSIONS;
const values = new Map();
const page = document.createElement("section");
export async function mount(root,{core}) {
  values.clear(); root.replaceChildren(); page.className="permission-center";
  const header=document.createElement("header"), title=document.createElement("h2"), subtitle=document.createElement("p");
  title.textContent="Центр разрешений"; subtitle.textContent="Запрашивай разрешения отдельно и проверяй их состояние."; header.append(title,subtitle);
  const list=document.createElement("div"); list.className="permission-center__list";
  const systemTitle=document.createElement("h3"); systemTitle.textContent="Только системные приложения";
  const systemList=document.createElement("div"); systemList.className="permission-center__list permission-center__list--system";
  const footer=document.createElement("footer"), refresh=document.createElement("button");
  refresh.type="button"; refresh.textContent="Обновить статусы"; footer.append(refresh);
  page.append(header,list,systemTitle,systemList,footer); root.append(page);
  function addRow(item,systemOnly=false) {
    const row=document.createElement("article"); row.className="permission-center__row"; row.dataset.permission=item.id;
    const info=document.createElement("div"); info.className="permission-center__info";
    const name=document.createElement("strong"); name.textContent=item.label;
    const code=document.createElement("code"); code.textContent=item.id;
    const status=document.createElement("span"); status.className="permission-center__status";
    status.textContent=systemOnly?"Только системное приложение":"Проверка…";
    info.append(name,code,status);
    const actions=document.createElement("div"); actions.className="permission-center__actions";
    for(const [action,label] of [["request","Запросить"],["check","Проверить"],["revoke","Отозвать"]]) {
      const button=document.createElement("button"); button.type="button"; button.dataset.action=action; button.textContent=label;
      if(systemOnly) button.disabled=true;
      actions.append(button);
    }
    row.append(info,actions); (systemOnly?systemList:list).append(row);
  }
  PERMISSIONS.forEach(item=>addRow(item));
  SYSTEM_ONLY_PERMISSIONS.forEach(item=>addRow(item,true));
  function draw() {
    for(const item of PERMISSIONS) {
      const row=list.querySelector('[data-permission="'+item.id+'"]'), value=values.get(item.id);
      const status=row.querySelector(".permission-center__status");
      status.textContent=value===true?"Выдано":value===false?"Не выдано":value==="pending"?"Ожидает решения":"Нет данных";
      status.dataset.state=value===true?"granted":value===false?"denied":value==="pending"?"pending":"unknown";
      row.querySelector('[data-action="revoke"]').disabled=value!==true;
      row.querySelector('[data-action="request"]').disabled=value===true || value==="pending";
    }
  }
  async function checkOne(id) {
    const granted=await core.policy.check(id,createPermissionScope(id));
    if(granted) values.set(id,true); else if(values.get(id)!=="pending") values.set(id,false);
  }
  async function refreshAll() {
    await Promise.all(PERMISSIONS.map(item=>checkOne(item.id).catch(error=>{values.set(item.id,null);console.warn("Permission check",item.id,error);})));
    draw();
  }
  list.addEventListener("click",async event=>{
    const button=event.target.closest("button[data-action]"); if(!button||!list.contains(button)||button.disabled)return;
    const row=button.closest("[data-permission]"), id=row.dataset.permission, action=button.dataset.action;
    const label=button.textContent; button.disabled=true; button.textContent="…";
    try {
      if(action==="request") {
        const result=await core.policy.request(id,createPermissionScope(id));
        values.set(id,result?.status==="granted"?true:result?.status==="denied"?false:"pending");
      } else if(action==="check") { values.delete(id); await checkOne(id); }
      else if(action==="revoke") { await core.policy.revoke(id); values.set(id,false); }
    } catch(error) {
      row.querySelector(".permission-center__status").textContent=(error.code||"ERROR")+": "+error.message;
    } finally { button.disabled=false; button.textContent=label; draw(); }
  });
  refresh.addEventListener("click",()=>refreshAll().catch(console.error));
  await refreshAll();
  const timer=setInterval(()=>refreshAll().catch(console.error),1500);
  return ()=>{clearInterval(timer);root.replaceChildren();};
}
