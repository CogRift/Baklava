async function installFallbackAppServices(ctx) {
  const state = ctx.state;
  const desktop = document.getElementById('desktop');
  const layer = ctx.windowsLayer || document.getElementById('windows-layer');

  if (!state.installedApps?.size || ctx.getModuleStatus?.('apps')?.state !== 'ready') {
    try {
      const { createBuiltinApps } = await import('./apps/builtin/index.js');
      state.installedApps ||= new Map();
      ctx.preinstalledApps ||= [];
      ctx.preinstalledAppIds ||= new Set();

      for (const descriptor of createBuiltinApps(ctx)) {
        if (state.installedApps.has(descriptor.id)) continue;
        try {
          let app = descriptor;
          if (descriptor.id === 'desktop' || descriptor.hidden) {
            const definition = await descriptor.load();
            app = { ...descriptor, ...definition, load: null, isBuiltin: true };
          }
          state.installedApps.set(app.id, app);
          ctx.preinstalledApps.push(app);
          ctx.preinstalledAppIds.add(app.id);
          if (app.id === 'desktop') ctx.homeApp = app;
          if (app.tiles?.length) ctx.registerAppTiles?.(app.id, app.tiles);
        } catch (error) {
          ctx.recordAppFailure?.(descriptor.id, error);
          console.warn('[Baklava:recovery] Приложение пропущено: ' + descriptor.id, error);
        }
      }
    } catch (error) {
      console.warn('[Baklava:recovery] Не удалось восстановить каталог приложений', error);
    }
  }

  if (typeof ctx.createWindow !== 'function') {
    ctx.createWindow = function createRecoveryWindow(appId, customContent, intent) {
      if (!layer) throw new Error('Слой окон недоступен');
      const id = 'recovery-' + appId + '-' + Date.now().toString(36);
      const win = document.createElement('section');
      win.className = 'app-window recovery-window';
      win.dataset.app = appId;
      win.dataset.id = id;
      win.setAttribute('role', 'dialog');
      win.setAttribute('aria-label', ctx.getAppDisplayName?.(appId) || appId);

      const bounds = desktop?.getBoundingClientRect() || { left: 0, top: 48, width: innerWidth, height: innerHeight - 112 };
      const compact = bounds.width <= 760 || bounds.height <= 520;
      const app = state.installedApps.get(appId);
      const defaultWidth = Math.min(1680, Math.round(bounds.width * 0.78));
      const defaultHeight = Math.min(980, Math.round(bounds.height * 0.82));
      const width = compact ? bounds.width : Math.min(app?.preferredSize?.width || defaultWidth, bounds.width - 24);
      const height = compact ? bounds.height : Math.min(app?.preferredSize?.height || defaultHeight, bounds.height - 24);
      win.style.left = (compact ? bounds.left : bounds.left + (bounds.width - width) / 2) + 'px';
      win.style.top = (compact ? bounds.top : bounds.top + (bounds.height - height) / 2) + 'px';
      win.style.width = width + 'px';
      win.style.height = height + 'px';
      win.style.zIndex = String(++state.nextZIndex);
      if (compact) win.classList.add('compact-window');

      const header = document.createElement('header');
      header.className = 'window-header';
      const title = document.createElement('span');
      title.className = 'window-title';
      title.textContent = app?.name || ctx.getAppDisplayName?.(appId) || appId;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'close-btn';
      close.setAttribute('aria-label', 'Закрыть окно');
      const closeIcon = document.createElement('span');
      closeIcon.className = 'material-icons';
      closeIcon.textContent = 'close';
      close.appendChild(closeIcon);
      header.append(title, close);

      const content = document.createElement('div');
      content.className = 'window-content';
      win.append(header, content);
      layer.appendChild(win);

      const windowState = { element: win, appType: appId, minimized: false, id, isFullscreen: false, cleanup: null };
      state.windows.set(id, windowState);

      const showError = error => {
        content.replaceChildren();
        const panel = document.createElement('section');
        panel.className = 'app-error';
        const heading = document.createElement('h2');
        heading.textContent = 'Не удалось открыть приложение';
        const message = document.createElement('p');
        message.textContent = error?.message || 'Модуль приложения недоступен';
        panel.append(heading, message);
        content.appendChild(panel);
        ctx.recordAppFailure?.(appId, error);
      };

      const setContent = result => {
        if (result instanceof Node) {
          content.replaceChildren(result);
          if (typeof result.cleanup === 'function') windowState.cleanup = () => result.cleanup();
        } else if (typeof result === 'string') {
          content.innerHTML = result;
        } else {
          showError(new Error('Приложение не вернуло содержимое'));
        }
      };

      const load = async () => {
        try {
          let definition = state.installedApps.get(appId);
          if (definition?.load && typeof definition.createWindow !== 'function') {
            const loaded = await definition.load();
            if (!loaded || typeof loaded.createWindow !== 'function') throw new Error('В модуле отсутствует createWindow');
            definition = { ...loaded, isBuiltin: true };
            state.installedApps.set(appId, definition);
            title.textContent = definition.name || appId;
          }
          if (!definition || typeof definition.createWindow !== 'function') throw new Error('Приложение не зарегистрировано');
          setContent(await definition.createWindow(intent, ctx));
        } catch (error) {
          showError(error);
        }
      };

      if (customContent) setContent(customContent);
      else {
        const loading = document.createElement('div');
        loading.className = 'app-loading';
        loading.textContent = 'Загрузка приложения…';
        content.appendChild(loading);
        queueMicrotask(load);
      }

      close.addEventListener('click', () => ctx.closeWindow(id));
      return id;
    };
  }

  if (typeof ctx.focusOrCreate !== 'function') {
    ctx.focusOrCreate = function focusRecoveryApp(appId, intent) {
      const existing = [...(state.windows?.values?.() || [])].find(item => item.appType === appId && !item.minimized);
      if (existing) {
        existing.element.style.zIndex = String(++state.nextZIndex);
        return existing.id;
      }
      return ctx.createWindow(appId, null, intent);
    };
  }

  if (typeof ctx.closeWindow !== 'function') {
    ctx.closeWindow = function closeRecoveryWindow(id) {
      const item = state.windows?.get(id);
      if (!item) return;
      try { item.cleanup?.(); } catch (error) { console.warn('[Baklava:recovery] Ошибка закрытия окна', error); }
      item.element?.remove();
      state.windows.delete(id);
    };
  }

  if (typeof ctx.bringToFront !== 'function') {
    ctx.bringToFront = win => { if (win) win.style.zIndex = String(++state.nextZIndex); };
  }
  if (typeof ctx.getAppDisplayName !== 'function') {
    ctx.getAppDisplayName = id => state.installedApps.get(id)?.name || id;
  }
  if (typeof ctx.getAppIcon !== 'function') {
    ctx.getAppIcon = id => state.installedApps.get(id)?.icon || 'apps';
  }
  if (typeof ctx.attachIconHandlers !== 'function') {
    ctx.attachIconHandlers = button => button.addEventListener('click', () => ctx.focusOrCreate(button.dataset.app));
  }

  const drawer = ctx.appDrawer || document.getElementById('app-drawer');
  const drawerOverlay = ctx.appDrawerOverlay || document.getElementById('app-drawer-overlay');
  if (typeof ctx.renderAppDrawer !== 'function') {
    ctx.renderAppDrawer = function renderRecoveryDrawer() {
      const container = document.getElementById('drawer-apps-container');
      if (!container) return;
      container.replaceChildren();
      for (const app of state.installedApps.values()) {
        if (app.hidden || app.id === 'desktop') continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'desktop-icon';
        button.style.position = 'static';
        button.style.width = '100%';
        const icon = document.createElement('span');
        icon.className = 'material-icons';
        icon.textContent = app.icon || 'apps';
        const name = document.createElement('span');
        name.textContent = app.name || app.id;
        button.append(icon, name);
        button.addEventListener('click', () => {
          ctx.focusOrCreate(app.id);
          ctx.toggleDrawer(false);
        });
        container.appendChild(button);
      }
    };
  }
  if (typeof ctx.toggleDrawer !== 'function') {
    ctx.toggleDrawer = show => {
      drawer?.classList.toggle('active', show);
      drawerOverlay?.classList.toggle('active', show);
    };
  }

  const openDrawer = document.getElementById('app-drawer-btn');
  if (openDrawer && openDrawer.dataset.recoveryBound !== 'true') {
    openDrawer.dataset.recoveryBound = 'true';
    openDrawer.addEventListener('click', () => {
      ctx.renderAppDrawer?.();
      ctx.toggleDrawer?.(true);
    });
  }
  const closeDrawer = document.getElementById('close-drawer');
  if (closeDrawer && closeDrawer.dataset.recoveryBound !== 'true') {
    closeDrawer.dataset.recoveryBound = 'true';
    closeDrawer.addEventListener('click', () => ctx.toggleDrawer?.(false));
  }
  drawerOverlay?.addEventListener('click', () => ctx.toggleDrawer?.(false));

  window.BaklavaAPI = Object.assign(window.BaklavaAPI || {}, {
    openApp: (appId, intent) => ctx.focusOrCreate(appId, intent),
    closeApp: id => ctx.closeWindow(id),
    openQS: () => ctx.openQSOnly?.(),
    openNotifications: () => ctx.openNotifOnly?.(),
    closeShade: () => ctx.closeAllShade?.(),
    setWallpaper: wallpaper => {
      state.wallpaper = wallpaper;
      try { localStorage.setItem('wallpaper', wallpaper); } catch {}
      ctx.applyWallpaper?.();
    },
    setAccent: color => ctx.applyAccentColor?.(color),
    getState: () => state
  });

  if (ctx.homeApp && desktop && !desktop.querySelector('.home-app')) {
    ctx.homeApp.mount?.(desktop);
  }
  ctx.homeApp?.renderIcons?.([...state.installedApps.values()]);
  ctx.renderAppDrawer?.();
}


async function recoverWorkspace(ctx) {
  const desktop = document.getElementById('desktop');
  const failedSteps = [];
  const step = async (label, action) => {
    try {
      return await action?.();
    } catch (error) {
      failedSteps.push({ label, error });
      console.warn('[Baklava:recovery] Пропущен шаг "' + label + '"', error);
      ctx.recordAppFailure?.('recovery:' + label, error);
      return null;
    }
  };

  await step('Хранилище', () => ctx.ensureFileSystem?.());
  await step('Пользовательские приложения', () => ctx.loadInstalledApps?.());

  if (!ctx.homeApp) ctx.homeApp = ctx.state?.installedApps?.get?.('desktop') || null;

  let mounted = false;
  if (desktop && typeof ctx.homeApp?.mount === 'function') {
    try {
      ctx.homeApp.mount(desktop);
      mounted = true;
    } catch (error) {
      failedSteps.push({ label: 'Рабочий стол', error });
      ctx.recordAppFailure?.('recovery:desktop', error);
      console.warn('[Baklava:recovery] Не удалось создать рабочий стол', error);
    }
  }

  if (desktop && !mounted) {
    const fallback = document.createElement('main');
    fallback.className = 'home-app home-app-fallback';
    const content = document.createElement('section');
    content.className = 'home-app-fallback-content';
    const icon = document.createElement('span');
    icon.className = 'material-icons';
    icon.textContent = 'build_circle';
    const heading = document.createElement('h2');
    heading.textContent = 'Baklava запущена в режиме восстановления';
    const message = document.createElement('p');
    message.textContent = 'Часть системных модулей недоступна. Остальные компоненты продолжают работать.';
    const details = document.createElement('p');
    const broken = (ctx.getModuleReport?.() || []).filter(item => item.state === 'failed' || item.state === 'skipped');
    details.textContent = broken.length
      ? 'Не загружены: ' + broken.map(item => item.id).join(', ')
      : 'Приложение рабочего стола не удалось загрузить.';
    const openApps = document.createElement('button');
    openApps.type = 'button';
    openApps.className = 'button button-primary';
    openApps.textContent = 'Открыть доступные приложения';
    openApps.addEventListener('click', () => ctx.renderAppDrawer?.());
    content.append(icon, heading, message, details, openApps);
    fallback.appendChild(content);
    desktop.replaceChildren(fallback);
  }

  await step('Системные компоненты', () => ctx.SystemAPI?.initDefaultComponents?.());
  await step('Плитки', () => ctx.renderTiles?.());
  await step('Уведомления', () => ctx.renderNotifications?.());
  await step('Каталог приложений', () => ctx.renderAppDrawer?.());
  await step('Обновление ярлыков рабочего стола', () => {
    ctx.homeApp?.renderIcons?.([...ctx.state.installedApps.values()]);
  });
  await step('Оформление', () => ctx.applyWallpaper?.());
  await step('Системные индикаторы', () => {
    ctx.initBattery?.();
    ctx.updateClocks?.();
  });

  window.state = ctx.state;
  window.renderTiles = (...args) => ctx.renderTiles?.(...args);
  window.renderNotifications = (...args) => ctx.renderNotifications?.(...args);
  window.closeAllShade = (...args) => ctx.closeAllShade?.(...args);
  window.openQSOnly = (...args) => ctx.openQSOnly?.(...args);
  window.openNotifOnly = (...args) => ctx.openNotifOnly?.(...args);

  document.documentElement.dataset.systemHealth = 'degraded';
  if (failedSteps.length) console.warn('[Baklava] Восстановление завершено с пропущенными шагами', failedSteps);

  const boot = document.getElementById('boot-screen');
  if (boot) {
    boot.classList.remove('boot-failed');
    boot.style.opacity = '0';
    window.setTimeout(() => {
      if (boot.isConnected) boot.style.display = 'none';
    }, 450);
  }
}

(async function startBaklava() {
  const bootScreen = document.getElementById('boot-screen');
  const bootStatus = document.getElementById('boot-status');
  const setStatus = message => {
    if (bootStatus) bootStatus.textContent = message;
  };

  let kernel;
  try {
    setStatus('Загрузка ядра…');
    const { createKernel } = await import('./core/kernel.js');
    kernel = createKernel();
    window.BaklavaKernel = kernel;
  } catch (error) {
    console.error('[Baklava] Не удалось загрузить ядро', error);
    if (bootStatus) bootStatus.textContent = 'Не удалось загрузить ядро: ' + error.message;
    if (bootScreen) {
      bootScreen.classList.add('boot-failed');
      bootScreen.style.opacity = '1';
      bootScreen.style.display = 'flex';
    }
    return;
  }

  const modules = [
    { id: 'core', source: './core/runtime.js', critical: true, register: 'registerCore', initialize: 'initializeCore' },
    { id: 'filesystem', source: './core/filesystem.js', requires: ['core'], register: 'registerFileSystem', initialize: 'initializeFileSystem' },
    { id: 'appearance', source: './core/appearance.js', requires: ['core'], register: 'registerAppearance', initialize: 'initializeAppearance' },
    { id: 'animation', source: './core/animation.js', requires: ['core'], register: 'registerAnimation', initialize: 'initializeAnimation' },
    { id: 'apps', source: './apps/catalog.js', requires: ['core'], optionalRequires: ['filesystem'], initialize: 'initializeApps' },
    { id: 'widgets', source: './core/widgets.js', requires: ['core', 'apps'], register: 'registerWidgets', initialize: 'initializeWidgets' },
    { id: 'drag', source: './desktop/drag.js', requires: ['core'], register: 'registerDrag', initialize: 'initializeDrag' },
    { id: 'windows', source: './desktop/window-manager.js', requires: ['core', 'drag'], register: 'registerWindows', initialize: 'initializeWindows' },
    { id: 'quick-settings', source: './panels/quick-settings.js', requires: ['core'], optionalRequires: ['windows', 'widgets'], register: 'registerQuickSettings', initialize: 'initializeQuickSettings' },
    { id: 'notifications', source: './panels/notifications.js', requires: ['core'], register: 'registerNotifications', initialize: 'initializeNotifications' },
    { id: 'intents', source: './apps/intents.js', requires: ['core'], optionalRequires: ['apps', 'windows', 'quick-settings', 'notifications'], register: 'registerIntents', initialize: 'initializeIntents' },
    { id: 'launcher', source: './apps/launcher.js', requires: ['core'], optionalRequires: ['apps', 'windows', 'intents'], register: 'registerLauncher', initialize: 'initializeLauncher' },
    { id: 'boot', source: './platform/boot.js', requires: ['core'], optionalRequires: ['filesystem', 'apps', 'widgets', 'appearance', 'launcher', 'quick-settings', 'notifications'], register: 'registerBoot', initialize: 'initializeBoot' },
    { id: 'startup', source: './platform/startup.js', requires: ['core'], optionalRequires: ['boot', 'launcher', 'windows', 'quick-settings', 'notifications'], initialize: 'initializeStartup' }
  ];

  let criticalLoadError = null;
  setStatus('Подключение системных модулей…');
  for (const definition of modules) {
    try {
      const loaded = await import(definition.source);
      kernel.defineModule(definition.id, {
        critical: definition.critical,
        requires: definition.requires,
        optionalRequires: definition.optionalRequires,
        register: definition.register ? loaded[definition.register] : undefined,
        initialize: definition.initialize ? loaded[definition.initialize] : undefined
      });
    } catch (error) {
      kernel.recordModuleFailure(definition.id, error, 'load');
      if (definition.critical) criticalLoadError = error;
      console.error('[Baklava] Модуль пропущен: ' + definition.id, error);
    }
  }

  try {
    setStatus('Запуск системы…');
    if (criticalLoadError) throw new Error('Не удалось загрузить обязательный модуль ядра: ' + criticalLoadError.message);
    await kernel.start();
    window.BaklavaKernel = kernel;

    const missingAppServices = ['apps', 'windows', 'intents', 'launcher']
      .filter(id => kernel.getModuleStatus(id).state !== 'ready');
    if (missingAppServices.length) {
      console.warn('[Baklava] Включается резервное управление приложениями:', missingAppServices);
      await installFallbackAppServices(kernel);
    }
    window.BaklavaDiagnostics = {
      get phase() { return kernel.phase; },
      get modules() { return kernel.getModuleReport(); },
      get errors() { return kernel.getErrors(); },
      retryModule: id => window.BaklavaModuleRecovery?.retry(id)
    };

    const startupState = kernel.getModuleStatus('startup');
    if (startupState.state !== 'ready' || typeof kernel.bootSequence !== 'function') {
      console.warn('[Baklava] Запущен резервный сценарий рабочего пространства');
      if (typeof kernel.bootSequence === 'function') {
        try {
          await kernel.bootSequence();
        } catch (error) {
          console.warn('[Baklava] Штатный boot завершился ошибкой; включается восстановление', error);
          await recoverWorkspace(kernel);
        }
      } else {
        await recoverWorkspace(kernel);
      }
    }

    if (bootScreen && getComputedStyle(bootScreen).display !== 'none') {
      bootScreen.classList.remove('boot-failed');
      bootScreen.style.opacity = '0';
      window.setTimeout(() => {
        if (bootScreen.isConnected) bootScreen.style.display = 'none';
      }, 450);
    }

    if (kernel.hasDegradedModules) {
      console.warn('[Baklava] Система запущена с пропущенными модулями', kernel.getErrors());
      document.documentElement.dataset.systemHealth = 'degraded';
    } else {
      document.documentElement.dataset.systemHealth = 'healthy';
    }
  } catch (error) {
    console.error('[Baklava] Критическая ошибка запуска', error);
    setStatus('Критическая ошибка системы: ' + error.message);
    if (bootScreen) {
      bootScreen.classList.add('boot-failed');
      bootScreen.style.opacity = '1';
      bootScreen.style.display = 'flex';
    }
    window.BaklavaDiagnostics = {
      phase: kernel.phase,
      modules: kernel.getModuleReport(),
      errors: kernel.getErrors()
    };
  }
})();
