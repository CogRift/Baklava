export function registerFileSystem(ctx) {
  ctx.FileSystem = class FileSystem {
    constructor() {
      let data = {};
      try { data = JSON.parse(localStorage.getItem('fs') || '{}'); } catch { data = {}; }
      if (!data || typeof data !== 'object') data = {};
      if (!data['/data'] || typeof data['/data'] !== 'object') data['/data'] = {};
      if (!data['/data'].apps || typeof data['/data'].apps !== 'object') data['/data'].apps = {};
      if (!data['/system'] || typeof data['/system'] !== 'object') data['/system'] = {};
      this.data = data;
      this.save();
    }

    save() {
      try {
        localStorage.setItem('fs', JSON.stringify(this.data));
        return true;
      } catch (error) {
        console.error('[Baklava:filesystem] Не удалось сохранить данные', error);
        return false;
      }
    }

    getApps() {
      return this.data?.['/data']?.apps || {};
    }

    addApp(id, code) {
      if (!id || typeof code !== 'string') throw new TypeError('Некорректное приложение');
      this.data['/data'].apps[id] = code;
      return this.save();
    }

    removeApp(id) {
      delete this.data['/data'].apps[id];
      return this.save();
    }

    getBytes() {
      try { return new Blob([JSON.stringify(this.data)]).size; }
      catch { return 0; }
    }

    clearApps() {
      this.data['/data'].apps = {};
      return this.save();
    }
  };

  ctx.loadInstalledApps = function loadInstalledApps() {
    const apps = ctx.fs?.getApps?.() || {};
    for (const [appId, source] of Object.entries(apps)) {
      try {
        const module = {};
        new Function('exports', '"use strict";\\n' + source)(module);
        if (!module.id || !module.name || typeof module.createWindow !== 'function') {
          throw new Error('В приложении отсутствует id, name или createWindow');
        }
        ctx.state.installedApps.set(module.id, { ...module, isUserInstalled: true });
        if (module.tiles?.length) window.registerAppTiles?.(module.id, module.tiles);
      } catch (error) {
        ctx.recordAppFailure?.(appId, error);
        console.warn('[Baklava:filesystem] Приложение не загружено: ' + appId, error);
      }
    }
  };
}

export function initializeFileSystem(ctx) {
  ctx.fs = new ctx.FileSystem();
}
