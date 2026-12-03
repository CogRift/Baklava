export function registerLauncher(ctx) {
ctx.renderAppDrawer = function renderAppDrawer() {
      const cont = document.getElementById('drawer-apps-container');
      cont.innerHTML = '';
      [...ctx.state.installedApps.keys()].forEach(appId => {
        if (!ctx.state.installedApps.get(appId).hidden) {
          const btn = document.createElement('div');
          btn.className = 'desktop-icon';
          btn.style.position = 'static';
          btn.style.width = '100%';
          btn.innerHTML = `<span class="material-icons">${ctx.getAppIcon(appId)}</span><span>${ctx.getAppDisplayName(appId)}</span>`;
          btn.setAttribute('draggable', 'true');
          btn.addEventListener('dragstart', e => {
            e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'app', id: appId }));
            e.dataTransfer.effectAllowed = 'copy';
            btn.style.opacity = '0.5';
          });
          btn.addEventListener('dragend', e => { btn.style.opacity = ''; });
          btn.addEventListener('click', () => { ctx.focusOrCreate(appId); ctx.toggleDrawer(false); });
          cont.appendChild(btn);
        }
      });
    };

ctx.getAppIcon = function getAppIcon(appId) {
      if (ctx.state.installedApps.has(appId)) return ctx.state.installedApps.get(appId).icon||'extension';
      const m = { settings:'settings', calculator:'calculate', clock:'schedule', downloads:'download' };
      return m[appId]||'apps';
    };

ctx.toggleDrawer = function toggleDrawer(show) { ctx.appDrawer.classList.toggle('active', show); ctx.appDrawerOverlay.classList.toggle('active', show); };
}

export function initializeLauncher(ctx) {
document.getElementById('app-drawer-btn').onclick = () => { ctx.renderAppDrawer(); ctx.toggleDrawer(true); };

document.getElementById('close-drawer').onclick = () => ctx.toggleDrawer(false);

ctx.appDrawerOverlay.onclick = () => ctx.toggleDrawer(false);

document.getElementById('install-app-btn').onclick = function() { document.getElementById('install-app-file').click(); };

document.getElementById('install-app-file').onchange = function(e) {
      var file = e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function(ev) {
        try {
          var code = ev.target.result;
          var mod = {};
          new Function('exports', code)(mod);
          if (mod.id && mod.name && (typeof mod.createWindow === 'function' || (mod.tiles && mod.tiles.length))) {
            ctx.state.installedApps.set(mod.id, mod);
if (mod.tiles && mod.tiles.length) {
  window.registerAppTiles(mod.id, mod.tiles);
}
            ctx.fs.addApp(mod.id, code);
            ctx.SystemAPI.getComponent('desktop')?.renderIcons(Array.from(ctx.state.installedApps.values()));
            ctx.renderAppDrawer();
            alert('Приложение "' + mod.name + '" установлено');
          } else { alert('Ошибка: неверный формат приложения'); }
        } catch (err) { alert('Ошибка установки: ' + err.message); }
        e.target.value = '';
      };
      reader.readAsText(file);
    };

ctx.uninstallZone = document.getElementById('uninstall-dropzone');

ctx.uninstallZone.addEventListener('dragover', e => e.preventDefault());

ctx.uninstallZone.addEventListener('drop', e => {
      e.preventDefault();
      const raw = e.dataTransfer.getData('text/plain');
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data.type === 'app') {
        const appId = data.id;
        if (ctx.state.installedApps.has(appId) && !ctx.preinstalledApps.some(a => a.id === appId)) {
          ctx.state.installedApps.delete(appId);
          ctx.fs.removeApp(appId);
          window.unregisterAppTiles(appId);
          ctx.SystemAPI.getComponent('desktop')?.renderIcons(Array.from(ctx.state.installedApps.values()));
          ctx.renderAppDrawer();
        }
      } else if (data.type === 'widget') {
        const widgetEl = [...ctx.desktop.children].find(c => c.dataset?.widgetId === data.id);
        if (widgetEl) widgetEl.remove();
      }
      ctx.uninstallZone.classList.remove('active');
    });

document.getElementById('back-button').onclick = () => {
      if (ctx.qsPanel.classList.contains('active')||ctx.notifPanel.classList.contains('active')) ctx.closeAllShade();
      else if (ctx.appDrawer.classList.contains('active')) ctx.toggleDrawer(false);
      else { const wins = [...ctx.state.windows.values()].filter(w=>!w.minimized); if (wins.length) ctx.closeWindow(wins[wins.length-1].id); }
    };

ctx.desktop.addEventListener('contextmenu', e => {
      e.preventDefault();
      ctx.contextMenu.style.display = 'block';
      ctx.contextMenu.style.left = e.clientX + 'px';
      ctx.contextMenu.style.top = e.clientY + 'px';
      let menuHTML = `<div class="context-item" id="ctx-settings"><span class="material-icons">settings</span> Настройки</div>`;
      if (ctx.state.widgets.size > 0) {
        ctx.state.widgets.forEach((def, id) => {
          menuHTML += `<div class="context-item widget-menu-item" data-widget-id="${id}"><span class="material-icons">widgets</span> Виджет: ${def.name}</div>`;
        });
      }
      ctx.contextMenu.innerHTML = menuHTML;
      document.getElementById('ctx-settings').onclick = () => { ctx.focusOrCreate('settings'); ctx.contextMenu.style.display = 'none'; };
      document.querySelectorAll('.widget-menu-item').forEach(item => {
        item.onclick = () => {
          const widgetId = item.dataset.widgetId;
          ctx.createWidgetWindow(widgetId, e.clientX - 140, e.clientY - 100);
          ctx.contextMenu.style.display = 'none';
        };
      });
    });

window.addEventListener('click', () => ctx.contextMenu.style.display = 'none');
}
