export function registerBoot(ctx) {
  ctx.ensureFileSystem = function ensureFileSystem() {
    try {
      const current = JSON.parse(localStorage.getItem('fs') || '{}');
      const data = current && typeof current === 'object' ? current : {};
      if (!data['/data'] || typeof data['/data'] !== 'object') data['/data'] = {};
      if (!data['/data'].apps || typeof data['/data'].apps !== 'object') data['/data'].apps = {};
      if (!data['/system'] || typeof data['/system'] !== 'object') data['/system'] = {};
      localStorage.setItem('fs', JSON.stringify(data));
      return data;
    } catch (error) {
      console.warn('[Baklava:boot] Хранилище недоступно, используется память браузера', error);
      return { '/system': {}, '/data': { apps: {} } };
    }
  };

  ctx.bootSequence = async function bootSequence() {
    const boot = document.getElementById('boot-screen');
    const bar = document.getElementById('boot-progress-bar');
    const status = document.getElementById('boot-status');
    const log = (message, progress) => {
      if (status) status.textContent = message;
      if (bar) bar.style.width = progress + '%';
    };
    const step = async (label, progress, action) => {
      log(label, progress);
      try {
        return await action?.();
      } catch (error) {
        console.warn('[Baklava:boot] Пропущен шаг "' + label + '"', error);
        ctx.recordAppFailure?.('boot:' + label, error);
        return null;
      }
    };

    await step('Подготовка хранилища', 15, () => {
      ctx.ensureFileSystem();
      if (ctx.fs?.save) ctx.fs.save();
    });

    await step('Пользовательские приложения', 30, () => {
      ctx.loadInstalledApps?.();

      const availableIds = new Set((window.availableTiles || []).map(tile => tile.id));
      const seenTileIds = new Set();
      const cleanedTiles = (Array.isArray(ctx.state.tiles) ? ctx.state.tiles : []).filter(tile => {
        if (!tile || typeof tile.id !== 'string' || !availableIds.has(tile.id) || seenTileIds.has(tile.id)) return false;
        seenTileIds.add(tile.id);
        return true;
      });

      ctx.state.tiles = cleanedTiles;
      try { localStorage.setItem('tiles', JSON.stringify(cleanedTiles)); } catch {}

      const installedIds = new Set(ctx.state.installedApps.keys());
      const cleanedMap = new Map();
      for (const [appId, tileIds] of ctx.state.appTilesMap) {
        if (!installedIds.has(appId) || !Array.isArray(tileIds)) continue;
        const ownedIds = tileIds.filter(tileId => availableIds.has(tileId));
        if (ownedIds.length) cleanedMap.set(appId, ownedIds);
      }
      ctx.state.appTilesMap = cleanedMap;
      try { localStorage.setItem('appTilesMap', JSON.stringify(Array.from(cleanedMap.entries()))); } catch {}
    });
    await step('Домашнее пространство', 48, () => {
      if (ctx.homeApp?.mount) {
        ctx.homeApp.mount(ctx.desktop);
      } else {
        const fallback = document.createElement('section');
        fallback.className = 'home-app home-app-fallback';
        fallback.innerHTML = '<div><span class="material-icons">warning</span><h2>Рабочее пространство недоступно</h2><p>Системное приложение «Рабочий стол» не удалось загрузить.</p></div>';
        ctx.desktop?.replaceChildren(fallback);
      }
    });

    await step('Системные плитки и виджеты', 64, () => {
      ctx.SystemAPI?.initDefaultComponents?.();
      ctx.renderTiles?.();
      ctx.renderNotifications?.();
    });

    await step('Каталог приложений', 78, () => {
      ctx.renderAppDrawer?.();
      ctx.SystemAPI?.getComponent('desktop')?.renderIcons?.([...ctx.state.installedApps.values()]);
    });

    await step('Оформление', 90, () => ctx.applyWallpaper?.());
    log('Готово', 100);

    if (boot) {
      boot.classList.remove('boot-failed');
      boot.style.opacity = '0';
      await new Promise(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          boot.removeEventListener('transitionend', finish);
          boot.style.display = 'none';
          resolve();
        };
        boot.addEventListener('transitionend', finish, { once: true });
        window.setTimeout(finish, 550);
      });
    }
  };

  ctx.initBattery = async function initBattery() {
    try {
      const indicator = document.getElementById('battery-indicator');
      if (!navigator.getBattery) {
        if (indicator) indicator.style.display = 'none';
        return;
      }
      const battery = await navigator.getBattery();
      const update = () => ctx.SystemAPI?.getComponent('statusBar')?.updateBattery(battery.level * 100, battery.charging);
      update();
      battery.addEventListener('levelchange', update);
      battery.addEventListener('chargingchange', update);
    } catch (error) {
      console.info('[Baklava] Информация о батарее недоступна в этом браузере');
    }
  };

  ctx.updateClocks = function updateClocks() {
    ctx.SystemAPI?.getComponent('statusBar')?.updateTime();
    ctx.homeApp?.updateClock?.();
  };
}

export function initializeBoot() {}
