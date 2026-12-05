import { APP_PERMISSIONS, SYSTEM_ONLY_PERMISSIONS, createPermissionScope } from "./permissions.js";
const PERMISSIONS = APP_PERMISSIONS;
const values = new Map();
const page = document.createElement("section");
const LABEL_KEYS = Object.freeze({
  "device.location":"permLocation", "device.camera":"permCamera",
  "process.detached.multiple":"permDetachedMultiple",
  "audio.out.speaker":"permAudio", "files.user.read":"permFilesRead",
  "files.user.write":"permFilesWrite", "files.home.read":"permHomeRead",
  "files.home.write":"permHomeWrite", "files.app.read":"permAppRead",
  "files.app.write":"permAppWrite", "application.screen.embed":"permScreenEmbed",
  "fs.io.transform":"permFileTransform", "ui.design":"permDesign", "network.egress":"permNetwork",
  "system.localization":"permLocalization", "system-api.dynarouter.read":"permRouterRead",
  "system-api.dynarouter.node.register":"permToolboxRegister",
  "system-api.dynarouter.nodes.bulk-register":"permToolboxBulk",
  "system-api.kernel.modules.install":"systemKernelInstall",
  "system-api.kernel.modules.manage":"systemKernelManage",
  "system-api.extensions.install":"systemExtensionsInstall",
  "system-api.extensions.manage":"systemExtensionsManage",
  "system-api.publishers.manage":"systemPublishersManage",
  "system-api.migrations.manage":"systemMigrationsManage"
});
export async function mount(root,{core}) {
  const t=(key)=>core.i18n?.t?.(key) ?? key;
  const activeUserUid = core.session?.userUid || core.session?.uid || core.identity?.userUid || "local";
  values.clear(); root.replaceChildren(); page.className="permission-center";
  const header=document.createElement("header"), title=document.createElement("h2");
  title.textContent=t("title"); header.append(title);
  const list=document.createElement("div"); list.className="permission-center__list";
  const systemTitle=document.createElement("h3"); systemTitle.textContent=t("systemOnly");
  const systemList=document.createElement("div"); systemList.className="permission-center__list permission-center__list--system";
  const footer=document.createElement("footer"), refresh=document.createElement("button");
  refresh.type="button"; refresh.textContent=t("refresh"); footer.append(refresh);
  page.append(header,list,systemTitle,systemList,footer); root.append(page);
  function addRow(item,systemOnly=false) {
    const row=document.createElement("article"); row.className="permission-center__row"; row.dataset.permission=item.id;
    const info=document.createElement("div"); info.className="permission-center__info";
    const name=document.createElement("strong"); name.textContent=t(LABEL_KEYS[item.id] || item.label);
    const code=document.createElement("code"); code.textContent=item.id;
    const status=document.createElement("span"); status.className="permission-center__status";
    status.textContent=systemOnly?t("systemOnlyStatus"):t("checking");
    info.append(name,code,status);
    if(item.id === "files.app.read" || item.id === "files.app.write" || item.id === "application.screen.embed") {
      const target=document.createElement("input");
      target.type="text"; target.maxLength=64; target.autocomplete="off";
      target.spellcheck=false; target.placeholder=t("targetAppId");
      target.setAttribute("aria-label",t("targetAppId"));
      target.dataset.targetAppId="true"; target.className="permission-center__target-app";
      target.addEventListener("input",()=>{values.delete(item.id);});
      const distribution=document.createElement("select");
      distribution.dataset.targetDistribution="true";
      distribution.setAttribute("aria-label",t("targetDistribution"));
      for(const value of ["user","system"]) {
        const option=document.createElement("option"); option.value=value;
        option.textContent=value==="system"?t("distributionSystem"):t("distributionUser");
        distribution.append(option);
      }
      const owner=document.createElement("input"); owner.type="text"; owner.maxLength=64;
      owner.autocomplete="off"; owner.spellcheck=false; owner.value=activeUserUid;
      owner.dataset.targetOwnerUid="true"; owner.className="permission-center__target-app";
      owner.placeholder=t("targetOwnerUid"); owner.setAttribute("aria-label",t("targetOwnerUid"));
      distribution.addEventListener("change",()=>{
        if(distribution.value==="system") owner.value="system";
        else if(owner.value==="system") owner.value=activeUserUid;
        values.delete(item.id);
      });
      owner.addEventListener("input",()=>{values.delete(item.id);});
      info.append(target,distribution,owner);
      if(item.id === "application.screen.embed") {
        const activity=document.createElement("input");
        activity.type="text"; activity.maxLength=64; activity.autocomplete="off";
        activity.spellcheck=false; activity.placeholder=t("targetActivityId");
        activity.setAttribute("aria-label",t("targetActivityId"));
        activity.dataset.targetActivityId="true"; activity.className="permission-center__target-app";
        activity.addEventListener("input",()=>{values.delete(item.id);draw();});
        info.append(activity);
      }
    }
    const actions=document.createElement("div"); actions.className="permission-center__actions";
    for(const [action,label] of [["request",t("request")],["check",t("check")],["revoke",t("revoke")]]) {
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
      status.textContent=value===true?t("granted"):value===false?t("denied"):value==="pending"?t("pending"):t("noData");
      status.dataset.state=value===true?"granted":value===false?"denied":value==="pending"?"pending":"unknown";
      const targetRequired=item.id === "files.app.read" || item.id === "files.app.write" || item.id === "application.screen.embed";
      const targetAppValid=!targetRequired || /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(
        row.querySelector("[data-target-app-id]")?.value?.trim() || ""
      );
      const distribution=row.querySelector("[data-target-distribution]")?.value || "";
      const ownerUid=row.querySelector("[data-target-owner-uid]")?.value?.trim() || "";
      const ownerValid=/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(ownerUid) &&
        (distribution==="system"?ownerUid==="system":ownerUid!=="system");
      const distributionValid=["system","user"].includes(distribution);
      const activityValid=item.id !== "application.screen.embed" || /^[a-z][a-z0-9._-]{0,63}$/.test(
        row.querySelector("[data-target-activity-id]")?.value?.trim() || ""
      );
      const targetValid=targetAppValid && distributionValid && ownerValid && activityValid;
      row.querySelector('[data-action="revoke"]').disabled=value!==true;
      row.querySelector('[data-action="request"]').disabled=value===true || value==="pending" || !targetValid;
      row.querySelector('[data-action="check"]').disabled=!targetValid;
    }
  }
  function scopeForRow(id,row) {
    const targetAppId=row?.querySelector("[data-target-app-id]")?.value?.trim() || "";
    const targetDistribution=row?.querySelector("[data-target-distribution]")?.value || "";
    const targetOwnerUid=row?.querySelector("[data-target-owner-uid]")?.value?.trim() || "";
    const activityId=row?.querySelector("[data-target-activity-id]")?.value?.trim() || "";
    return createPermissionScope(id,{targetAppId,targetDistribution,targetOwnerUid,activityId});
  }
  async function checkOne(id,row=list.querySelector('[data-permission="'+id+'"]')) {
    if(id === "files.app.read" || id === "files.app.write" || id === "application.screen.embed") {
      if(!row?.querySelector("[data-target-app-id]")?.value?.trim() ||
          !row?.querySelector("[data-target-distribution]")?.value ||
          !row?.querySelector("[data-target-owner-uid]")?.value?.trim() ||
          (id === "application.screen.embed" && !row?.querySelector("[data-target-activity-id]")?.value?.trim())) {
        values.set(id,null);
        return;
      }
    }
    const granted=await core.policy.check(id,scopeForRow(id,row));
    if(granted) values.set(id,true); else if(values.get(id)!=="pending") values.set(id,false);
  }
  async function refreshAll() {
    await Promise.all(PERMISSIONS.map(item=>checkOne(item.id).catch(error=>{values.set(item.id,null);console.warn("Permission check",item.id,error);} )));
    draw();
  }
  list.addEventListener("click",async event=>{
    const button=event.target.closest("button[data-action]"); if(!button||!list.contains(button)||button.disabled)return;
    const row=button.closest("[data-permission]"), id=row.dataset.permission, action=button.dataset.action;
    const label=button.textContent; button.disabled=true; button.textContent="…";
    try {
      if(action==="request") {
        const result=await core.policy.request(id,scopeForRow(id,row));
        values.set(id,result?.status==="granted"?true:result?.status==="denied"?false:"pending");
      } else if(action==="check") { values.delete(id); await checkOne(id,row); }
      else if(action==="revoke") { await core.policy.revoke(id); values.set(id,false); }
    } catch(error) {
      row.querySelector(".permission-center__status").textContent=(error.code||"ERROR")+": "+error.message;
    } finally { button.disabled=false; button.textContent=t(action); draw(); }
  });
  function renderLocale() {
    title.textContent=t("title");
    systemTitle.textContent=t("systemOnly");
    refresh.textContent=t("refresh");
    for(const item of PERMISSIONS) {
      const row=list.querySelector('[data-permission="'+item.id+'"]');
      row.querySelector("strong").textContent=t(LABEL_KEYS[item.id] || item.label);
      const target=row.querySelector("[data-target-app-id]");
      if(target) { target.placeholder=t("targetAppId"); target.setAttribute("aria-label",t("targetAppId")); }
      const distribution=row.querySelector("[data-target-distribution]");
      if(distribution) distribution.setAttribute("aria-label",t("targetDistribution"));
      const owner=row.querySelector("[data-target-owner-uid]");
      if(owner) { owner.placeholder=t("targetOwnerUid"); owner.setAttribute("aria-label",t("targetOwnerUid")); }
      const activity=row.querySelector("[data-target-activity-id]");
      if(activity) { activity.placeholder=t("targetActivityId"); activity.setAttribute("aria-label",t("targetActivityId")); }
      for(const button of row.querySelectorAll("button[data-action]")) {
        button.textContent=t(button.dataset.action);
      }
    }
    for(const item of SYSTEM_ONLY_PERMISSIONS) {
      const row=systemList.querySelector('[data-permission="'+item.id+'"]');
      row.querySelector("strong").textContent=t(LABEL_KEYS[item.id] || item.label);
      row.querySelector(".permission-center__status").textContent=t("systemOnlyStatus");
      for(const button of row.querySelectorAll("button[data-action]")) {
        button.textContent=t(button.dataset.action);
      }
    }
    draw();
  }
  refresh.addEventListener("click",()=>refreshAll().catch(console.error));
  const unsubscribeLocale=core.i18n?.subscribe?.(renderLocale) || (()=>{});
  await refreshAll();
  const timer=setInterval(()=>refreshAll().catch(console.error),1500);
  return ()=>{clearInterval(timer);unsubscribeLocale();root.replaceChildren();};
}
