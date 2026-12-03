export function registerIntents(ctx) {
ctx.saveTypeData = function saveTypeData() {
      const tr = {}; ctx.state.typeRegistry.forEach((v,k) => tr[k] = v);
      localStorage.setItem('typeRegistry', JSON.stringify(tr));
      const da = {}; ctx.state.defaultApps.forEach((v,k) => da[k] = v);
      localStorage.setItem('defaultApps', JSON.stringify(da));
    };

ctx.registerAppTypes = function registerAppTypes(app) {
      if (!app.intentFilters) return;
      app.intentFilters.forEach(type => {
        if (!ctx.state.typeRegistry.has(type)) ctx.state.typeRegistry.set(type, []);
        const arr = ctx.state.typeRegistry.get(type);
        if (!arr.includes(app.id)) arr.push(app.id);
      });
    };

ctx.showOpenWithDialog = function showOpenWithDialog(type, intent, handlers, resolve) {
      ctx.state.openWithCallback = { type, intent, handlers, resolve };
      const overlay = document.getElementById('open-with-overlay');
      const grid = document.getElementById('open-with-grid');
      const title = document.getElementById('open-with-title');
      title.textContent = `Открыть ${intent?.label || type}`;
      grid.innerHTML = '';
      handlers.forEach(appId => {
        const app = ctx.state.installedApps.get(appId);
        if (!app) return;
        const div = document.createElement('div');
        div.className = 'open-with-app';
        div.innerHTML = `<span class="material-icons">${app.icon || 'apps'}</span><span>${app.name}</span>`;
        div.onclick = () => ctx.selectOpenWith(appId, false);
        grid.appendChild(div);
      });
      overlay.classList.add('active');
      document.getElementById('open-with-once').onclick = () => ctx.selectOpenWith(null, false);
      document.getElementById('open-with-always').onclick = () => {
        const first = handlers[0];
        if (first) { ctx.state.defaultApps.set(type, first); ctx.saveTypeData(); ctx.selectOpenWith(first, true); }
      };
    };

ctx.selectOpenWith = function selectOpenWith(appId, isDefault) {
      document.getElementById('open-with-overlay').classList.remove('active');
      const cb = ctx.state.openWithCallback;
      if (!cb) return;
      const chosen = appId || cb.handlers[0];
      cb.resolve(chosen);
      ctx.state.openWithCallback = null;
    };
}

export function initializeIntents(ctx) {
ctx.state.typeRegistry = new Map();

ctx.state.defaultApps = new Map();

ctx.state.openWithCallback = null;

try {
      const saved = JSON.parse(localStorage.getItem('typeRegistry') || '{}');
      for (const [k,v] of Object.entries(saved)) ctx.state.typeRegistry.set(k, v);
    } catch(e) {}

try {
      const saved = JSON.parse(localStorage.getItem('defaultApps') || '{}');
      for (const [k,v] of Object.entries(saved)) ctx.state.defaultApps.set(k, v);
    } catch(e) {}

window.BaklavaAPI = {
  openApp(appId, intent) { ctx.focusOrCreate(appId, intent); },
  closeApp(id) { ctx.closeWindow(id); },
  openQS() { ctx.openQSOnly(); },
  openNotifications() { ctx.openNotifOnly(); },
  closeShade() { ctx.closeAllShade(); },
  setWallpaper(w) { ctx.state.wallpaper = w; localStorage.setItem('wallpaper', w); ctx.applyWallpaper(); },
  setAccent(c) { ctx.applyAccentColor(c); },
  getState() { return ctx.state; },
  registerApp(appDef) {
    if (appDef && appDef.id && appDef.createWindow) {
      ctx.state.installedApps.set(appDef.id, appDef);
      ctx.registerAppTypes(appDef);
      ctx.saveTypeData();
      ctx.renderAppDrawer();
      ctx.SystemAPI.getComponent('desktop')?.renderIcons(Array.from(ctx.state.installedApps.values()));
    }
  },
  registerTypeHandler(appId, type) {
    if (!ctx.state.typeRegistry.has(type)) ctx.state.typeRegistry.set(type, []);
    const arr = ctx.state.typeRegistry.get(type);
    if (!arr.includes(appId)) arr.push(appId);
    ctx.saveTypeData();
  },
  setDefaultApp(type, appId) {
    ctx.state.defaultApps.set(type, appId);
    ctx.saveTypeData();
  },
  resolveIntent(intent) {
    return new Promise((resolve) => {
      const type = intent?.type || intent?.mime || 'text/plain';
      const defaultApp = ctx.state.defaultApps.get(type);
      const handlers = ctx.state.typeRegistry.get(type) || [];
      if (defaultApp && handlers.includes(defaultApp)) {
        resolve(defaultApp);
      } else if (handlers.length === 1) {
        resolve(handlers[0]);
      } else if (handlers.length > 1) {
        ctx.showOpenWithDialog(type, intent, handlers, resolve);
      } else {
        resolve(null);
      }
    });
  },
  on(event, cb) { if (!window._be) window._be = {}; if (!window._be[event]) window._be[event] = []; window._be[event].push(cb); },
  emit(event, data) { if (window._be?.[event]) window._be[event].forEach(cb => cb(data)); },
  setNotifContent(notifId, htmlString) {
    const card = document.querySelector(`.notification-card[data-notif-id="${notifId}"]`);
    if (card) {
      const extra = card.querySelector('.notif-extra');
      if (extra) extra.innerHTML = htmlString;
      const notif = ctx.state.notifications.find(n => n.id === notifId);
      if (notif) notif.content = htmlString;
    }
  },
  getNotifContentContainer(notifId) {
    const card = document.querySelector(`.notification-card[data-notif-id="${notifId}"]`);
    return card ? card.querySelector('.notif-extra') : null;
  },
  // Хранилище провайдеров живых обоев
_liveWallpaperProviders: new Map(),
_liveWallpaperInterval: null,
_currentLiveProvider: null,

// Зарегистрировать приложение как поставщик живых обоев
registerLiveWallpaperProvider: function(appId, provider) {
  if (provider && typeof provider.getBackground === 'function') {
    window.liveWallpaperProviders.set(appId, provider);
  }
},
unregisterLiveWallpaperProvider: function(appId) {
  window.liveWallpaperProviders.delete(appId);
  if (window.currentLiveProvider === appId) {
    this.clearLiveWallpaper();
  }
},
setLiveWallpaper: function(appId) {
  const provider = window.liveWallpaperProviders.get(appId);
  if (!provider) return false;
  this.clearLiveWallpaper();
  window.currentLiveProvider = appId;
  ctx.state.wallpaper = 'live:' + appId;
  localStorage.setItem('wallpaper', ctx.state.wallpaper);
  // Запускаем интервал обновления фона и палитры
  const update = () => {
    if (typeof provider.getBackground === 'function') {
      const bg = provider.getBackground();
      if (bg) ctx.desktop.style.background = bg;
    }
    if (typeof provider.getColor === 'function') {
      const color = provider.getColor();
      if (color) ctx.applyAccentColor(color);
    }
  };
  update();
  window.liveWallpaperInterval = setInterval(update, provider.interval || 1000);
  return true;
},
clearLiveWallpaper: function() {
  if (window.liveWallpaperInterval) {
    clearInterval(window.liveWallpaperInterval);
    window.liveWallpaperInterval = null;
  }
  window.currentLiveProvider = null;
  // Восстанавливаем статические обои
  ctx.state.wallpaper = 'grad1'; // или последний статический
  localStorage.setItem('wallpaper', ctx.state.wallpaper);
  ctx.applyWallpaper();
},
openPopup(options) {
        return new Promise((resolve) => {
            const popup = new ctx.BaklavaPopup({
                ...options,
                onClose: resolve
            });
            // Возвращаем объект для возможного управления (закрытие извне)
            resolve.popup = popup;
        });
    },

};

document.getElementById('open-with-overlay').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        document.getElementById('open-with-overlay').classList.remove('active');
        const cb = ctx.state.openWithCallback;
        if (cb) { cb.resolve(cb.handlers[0]); ctx.state.openWithCallback = null; }
      }
    });

ctx.preinstalledApps.forEach(app => {
      if (app.intentFilters) ctx.registerAppTypes(app);
    });
}
