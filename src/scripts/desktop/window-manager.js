function transferDragLine(dragLine, placeInDestination, keepVisible) {
  if (!dragLine) return;
  const before = dragLine.getBoundingClientRect();
  const reducedMotion = document.documentElement.classList.contains('reduced-motion')
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  dragLine.style.transition = 'none';
  dragLine.style.opacity = '1';
  placeInDestination();

  const after = dragLine.getBoundingClientRect();
  const deltaX = before.left - after.left;
  const deltaY = before.top - after.top;

  dragLine.style.transform = `translate(calc(-50% + ${deltaX}px), calc(-50% + ${deltaY}px))`;
  dragLine.getBoundingClientRect();

  const cleanup = () => {
    dragLine.removeEventListener('transitionend', onTransitionEnd);
    window.clearTimeout(fallbackTimer);
    dragLine.style.transform = '';
    dragLine.style.transition = '';
    dragLine.style.opacity = '';
  };
  const onTransitionEnd = event => {
    if (event.target === dragLine && event.propertyName === 'transform') cleanup();
  };
  let fallbackTimer;

  if (reducedMotion || (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5)) {
    cleanup();
    return;
  }

  dragLine.addEventListener('transitionend', onTransitionEnd);
  fallbackTimer = window.setTimeout(cleanup, 280);
  requestAnimationFrame(() => {
    dragLine.style.transition = 'transform 220ms cubic-bezier(.2,.8,.2,1), opacity 160ms ease';
    dragLine.style.transform = 'translate(-50%, -50%)';
    if (!keepVisible) dragLine.style.opacity = '';
  });
}

export function registerWindows(ctx) {
ctx.createWindow = function createWindow(appType, customContent, intent, sourceRect = null) {
  const id = `${appType}-${Date.now()}`;
  const win = document.createElement('div');
  win.className = 'app-window';
  win.setAttribute('role', 'dialog');
  win.setAttribute('aria-label', ctx.getAppDisplayName(appType));
  win.dataset.app = appType;
  win.dataset.id = id;

  const desktopRect = ctx.desktop?.getBoundingClientRect() || { left: 0, top: 48, width: innerWidth, height: innerHeight - 112 };
  const appDefinition = ctx.state.installedApps.get(appType);
  const preferred = appDefinition?.preferredSize || {};
  const compact = innerWidth <= 760 || desktopRect.height <= 520;
  const defaultWidth = Math.min(1680, Math.round(desktopRect.width * 0.78));
  const defaultHeight = Math.min(980, Math.round(desktopRect.height * 0.82));
  const targetWidth = compact ? desktopRect.width : Math.min(preferred.width || defaultWidth, desktopRect.width - 24);
  const targetHeight = compact ? desktopRect.height : Math.min(preferred.height || defaultHeight, desktopRect.height - 24);
  const offset = (ctx.state.windows.size % 6) * 24;
  const targetLeft = compact ? desktopRect.left : Math.max(desktopRect.left + 12, desktopRect.left + (desktopRect.width - targetWidth) / 2 + offset - 48);
  const targetTop = compact ? desktopRect.top : Math.max(desktopRect.top + 12, desktopRect.top + (desktopRect.height - targetHeight) / 2 + offset - 48);

  win.style.left = targetLeft + 'px';
  win.style.top = targetTop + 'px';
  win.style.width = targetWidth + 'px';
  win.style.height = targetHeight + 'px';
  if (compact) win.classList.add('compact-window');

  win.style.zIndex = ++ctx.state.nextZIndex;

  const dragLine = document.createElement('div');
  dragLine.className = 'window-drag-line';

  const header = document.createElement('div');
  header.className = 'window-header';
  header.innerHTML = `<span class="window-title">${ctx.getAppDisplayName(appType)}</span>
    <div class="window-actions">
      <button class="minimize-btn" type="button" aria-label="Свернуть окно"><span class="material-icons">minimize</span></button>
      <button class="close-btn" type="button" aria-label="Закрыть окно"><span class="material-icons">close</span></button>
    </div>`;

  const content = document.createElement('div');
  content.className = 'window-content';

  const setContent = appContent => {
    if (appContent instanceof Node) {
      content.replaceChildren(appContent);
      const state = ctx.state.windows.get(id);
      if (state && typeof appContent.cleanup === 'function') state.cleanup = () => appContent.cleanup();
    } else if (typeof appContent === 'string') {
      content.innerHTML = appContent;
    } else {
      content.innerHTML = '<div class="app-error"><h2>Приложение не вернуло содержимое</h2><p>Проверьте модуль приложения.</p></div>';
    }
  };

  const renderLoadError = error => {
    ctx.recordAppFailure?.(appType, error);
    content.innerHTML = '';
    const panel = document.createElement('section');
    panel.className = 'app-error';
    const title = document.createElement('h2');
    title.textContent = 'Не удалось открыть приложение';
    const message = document.createElement('p');
    message.textContent = error?.message || 'Модуль приложения недоступен';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'button button-primary';
    retry.textContent = 'Повторить загрузку';
    retry.addEventListener('click', () => loadApp(true));
    panel.append(title, message, retry);
    content.appendChild(panel);
  };

  const loadApp = async retry => {
    try {
      let definition = ctx.state.installedApps.get(appType);
      if (retry && definition?.load) {
        definition = { ...definition };
      }
      if (definition?.load && typeof definition.createWindow !== 'function') {
        const loaded = await definition.load();
        if (!loaded || typeof loaded.createWindow !== 'function') throw new Error('В загруженном модуле нет функции createWindow');
        definition = { ...loaded, isBuiltin: true };
        ctx.state.installedApps.set(appType, definition);
      }
      if (!definition || typeof definition.createWindow !== 'function') throw new Error('Приложение не зарегистрировано или его модуль отсутствует');
      const result = await definition.createWindow(intent, ctx);
      if (!ctx.state.windows.has(id)) {
        if (result?.cleanup) result.cleanup();
        return;
      }
      await setContent(result);
      header.querySelector('.window-title').textContent = definition.name || ctx.getAppDisplayName(appType);
      win.setAttribute('aria-label', definition.name || ctx.getAppDisplayName(appType));
    } catch (error) {
      console.error('[Baklava:window] Ошибка загрузки приложения ' + appType, error);
      renderLoadError(error);
    }
  };

  if (customContent) {
    setContent(customContent);
  } else {
    const definition = ctx.state.installedApps.get(appType);
    if (definition?.load && typeof definition.createWindow !== 'function') {
      content.innerHTML = '<div class="app-loading"><span class="material-icons">hourglass_top</span><p>Загрузка приложения…</p></div>';
      queueMicrotask(() => loadApp(false));
    } else if (definition && typeof definition.createWindow === 'function') {
      try {
        const result = definition.createWindow(intent, ctx);
        if (result && typeof result.then === 'function') {
          content.innerHTML = '<div class="app-loading"><span class="material-icons">hourglass_top</span><p>Подготовка приложения…</p></div>';
          result.then(setContent).catch(renderLoadError);
        } else {
          setContent(result);
        }
      } catch (error) {
        renderLoadError(error);
      }
    } else {
      renderLoadError(new Error('Приложение не зарегистрировано'));
    }
  }

  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'resize-handle material-icons';
  resizeHandle.textContent = 'open_in_full';

  win.append(dragLine, header, content, resizeHandle);
  ctx.windowsLayer.appendChild(win);

  ctx.state.windows.set(id, {
    element: win,
    appType,
    minimized: false,
    id,
    isFullscreen: false,
    prevRect: null,
    cleanup: null
  });

  ctx.makeWindowDraggable(win, header);
  ctx.makeResizable(win, resizeHandle);

  win.querySelector('.close-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    ctx.closeWindow(id);
  });
  win.querySelector('.minimize-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    ctx.minimizeWindow(id);
  });

  win.addEventListener('mousedown', () => ctx.bringToFront(win));
  ctx.makeFullscreenDraggable(win, dragLine, id);

  // Анимация раскрытия из sourceRect
  if (sourceRect) {
    // Принудительный reflow
    win.offsetHeight;
    // Запускаем анимацию к целевым размерам и позиции
    win.style.transition = 'all 0.35s cubic-bezier(0.2, 0.9, 0.4, 1)';
    win.style.left = targetLeft + 'px';
    win.style.top = targetTop + 'px';
    win.style.width = targetWidth + 'px';
    win.style.height = targetHeight + 'px';

    // Убираем transition после завершения анимации
    const onTransitionEnd = () => {
      win.style.transition = '';
      win.removeEventListener('transitionend', onTransitionEnd);
    };
    win.addEventListener('transitionend', onTransitionEnd);
  }

  ctx.updateWindowCounter();
  ctx.updateTaskbarFullscreen();
  return id;
};

ctx.bringToFront = function bringToFront(win) { win.style.zIndex = ++ctx.state.nextZIndex; };

ctx.closeWindow = function closeWindow(id) {
      const obj = ctx.state.windows.get(id);
      if (!obj) return;
      if (obj.isFullscreen) ctx.exitFullscreen(id);
      obj.element.classList.add('closing');
      setTimeout(() => {
        if (obj.cleanup) { try { obj.cleanup(); } catch (error) { console.warn('[Baklava:window] Cleanup failed', error); } }
        obj.element.remove();
        ctx.state.windows.delete(id);
        if (obj.minimized) ctx.removeMinimizedTab(id);
        ctx.updateWindowCounter();
        ctx.updateTaskbarFullscreen();
      }, 200);
    };

ctx.updateTaskbarFullscreen = function updateTaskbarFullscreen() {
      let hasFullscreen = false;
      for (let [id, obj] of ctx.state.windows) {
        if (obj.isFullscreen && !obj.minimized) {
          hasFullscreen = true;
          break;
        }
      }
      ctx.taskbar.classList.toggle('fullscreen-active', hasFullscreen);
      ctx.statusBar?.classList.toggle('fullscreen-active', hasFullscreen);
    };

ctx.getAppDisplayName = function getAppDisplayName(appId) {
      if(ctx.state.installedApps.has(appId)) return ctx.state.installedApps.get(appId).name;
      const m={settings:'Настройки',calculator:'Калькулятор',clock:'Часы',downloads:'Загрузки'};
      return m[appId]||appId;
    };

ctx.makeWindowDraggable = function makeWindowDraggable(win, handle) {
  if (!win || !handle || handle.dataset.windowDragBound === 'true') return;
  handle.dataset.windowDragBound = 'true';

  let pointerId = null;
  let offsetX = 0;
  let offsetY = 0;

  const startDrag = event => {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.target.closest('button, input, select, textarea, .window-drag-line')) return;
    if (win.classList.contains('fullscreen')) return;

    const bounds = ctx.desktop.getBoundingClientRect();
    const rect = win.getBoundingClientRect();
    pointerId = event.pointerId;
    offsetX = event.clientX - rect.left;
    offsetY = event.clientY - rect.top;
    win.classList.add('dragging');
    win.style.transition = 'none';
    ctx.bringToFront(win);
    try { handle.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
  };

  const moveDrag = event => {
    if (pointerId === null || event.pointerId !== pointerId) return;
    const bounds = ctx.desktop.getBoundingClientRect();
    const maxLeft = Math.max(bounds.left, bounds.right - win.offsetWidth);
    const maxTop = Math.max(bounds.top, bounds.bottom - win.offsetHeight);
    const left = Math.max(bounds.left, Math.min(event.clientX - offsetX, maxLeft));
    const top = Math.max(bounds.top, Math.min(event.clientY - offsetY, maxTop));
    // Геометрия обновляется непосредственно в обработчике PointerEvent, без задержки кадра.
    win.style.left = left + 'px';
    win.style.top = top + 'px';
  };

  const endDrag = event => {
    if (pointerId === null || (event?.pointerId !== undefined && event.pointerId !== pointerId)) return;
    pointerId = null;
    win.style.transition = '';
    win.classList.remove('dragging');
  };

  handle.addEventListener('pointerdown', startDrag);
  handle.addEventListener('pointermove', moveDrag);
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
};

ctx.makeFullscreenDraggable = function makeFullscreenDraggable(win, dragLine, id) {
  const obj = ctx.state.windows.get(id);
  if (!obj || !dragLine || dragLine.dataset.gestureBound === 'true') return;
  dragLine.dataset.gestureBound = 'true';

  let pointerId = null;
  let startY = 0;

  const start = event => {
    if (event.button !== undefined && event.button !== 0) return;
    pointerId = event.pointerId;
    startY = event.clientY;
    dragLine.classList.add('handle-pressed');
    try { dragLine.setPointerCapture(event.pointerId); } catch {}
    event.preventDefault();
    event.stopPropagation();
  };

  const move = event => {
    if (pointerId === null || event.pointerId !== pointerId) return;
    // No animated preview: the handle remains fixed in the status bar while the gesture is tracked.
    const delta = event.clientY - startY;
    dragLine.dataset.dragDirection = delta < -24 ? 'up' : delta > 24 ? 'down' : 'idle';
  };

  const end = event => {
    if (pointerId === null || (event?.pointerId !== undefined && event.pointerId !== pointerId)) return;
    const delta = event.clientY - startY;
    pointerId = null;
    dragLine.classList.remove('handle-pressed');
    delete dragLine.dataset.dragDirection;

    if (obj.isFullscreen) {
      if (delta > 88) ctx.minimizeWindow(id);
      else if (delta > 24) ctx.exitFullscreen(id);
    } else if (obj.minimized) {
      if (delta < -88) {
        ctx.restoreWindow(id);
        ctx.enterFullscreen(id);
      } else if (delta < -24) ctx.restoreWindow(id);
    } else {
      if (delta < -24) ctx.enterFullscreen(id);
      else if (delta > 88) ctx.minimizeWindow(id);
    }
  };

  dragLine.addEventListener('pointerdown', start);
  dragLine.addEventListener('pointermove', move);
  dragLine.addEventListener('pointerup', end);
  dragLine.addEventListener('pointercancel', end);
};

ctx.enterFullscreen = function enterFullscreen(id) {
  const obj = ctx.state.windows.get(id);
  if (!obj || obj.isFullscreen) return;
  for (const [otherId, other] of ctx.state.windows) {
    if (otherId !== id && other.isFullscreen && !other.minimized) ctx.exitFullscreen(otherId);
  }

  const win = obj.element;
  const desktopRect = ctx.desktop.getBoundingClientRect();
  obj.prevRect = { left: win.style.left, top: win.style.top, width: win.style.width, height: win.style.height };
  obj.isFullscreen = true;
  win.classList.add('fullscreen');
  win.style.transform = 'none';
  win.style.willChange = 'auto';
  win.style.left = desktopRect.left + 'px';
  win.style.top = desktopRect.top + 'px';
  win.style.width = desktopRect.width + 'px';
  win.style.height = desktopRect.height + 'px';

  const dragLine = win.querySelector('.window-drag-line');
  if (dragLine && ctx.statusBar) {
    transferDragLine(dragLine, () => {
      obj.fullscreenHandlePlaceholder = document.createComment('fullscreen-drag-handle');
      dragLine.before(obj.fullscreenHandlePlaceholder);
      dragLine.classList.add('fullscreen-handle');
      ctx.statusBar.appendChild(dragLine);
      ctx.updateTaskbarFullscreen();
    }, true);
  } else {
    ctx.updateTaskbarFullscreen();
  }
};

ctx.exitFullscreen = function exitFullscreen(id) {
  const obj = ctx.state.windows.get(id);
  if (!obj || !obj.isFullscreen) return;
  const win = obj.element;
  obj.isFullscreen = false;
  win.classList.remove('fullscreen');
  if (obj.prevRect) {
    win.style.left = obj.prevRect.left;
    win.style.top = obj.prevRect.top;
    win.style.width = obj.prevRect.width;
    win.style.height = obj.prevRect.height;
  } else {
    win.style.left = '100px';
    win.style.top = '80px';
    win.style.width = '400px';
    win.style.height = '350px';
  }

  const dragLine = ctx.statusBar?.querySelector('.window-drag-line.fullscreen-handle')
    || document.querySelector('#status-bar .window-drag-line.fullscreen-handle')
    || win.querySelector('.window-drag-line');

  if (dragLine) {
    transferDragLine(dragLine, () => {
      dragLine.classList.remove('fullscreen-handle', 'active-gesture', 'preview-minimize');
      if (obj.fullscreenHandlePlaceholder?.parentNode) {
        obj.fullscreenHandlePlaceholder.replaceWith(dragLine);
      } else if (dragLine.parentElement !== win) {
        win.insertBefore(dragLine, win.firstChild);
      }
      obj.fullscreenHandlePlaceholder = null;
      ctx.updateTaskbarFullscreen();
    }, false);
  } else {
    ctx.updateTaskbarFullscreen();
  }
};

ctx.minimizeWindow = function minimizeWindow(id) {
      const obj = ctx.state.windows.get(id);
      if (!obj || obj.minimized) return;
      const container = document.getElementById('minimized-windows');
      const app = ctx.state.installedApps.get(obj.appType);
      const icon = app ? app.icon : 'apps';
      const title = ctx.getAppDisplayName(obj.appType);
      let tab = document.querySelector(`.minimized-tab[data-window-id="${id}"]`);
      if (!tab) {
        tab = document.createElement('div');
        tab.className = 'minimized-tab';
        tab.dataset.windowId = id;
        tab.innerHTML = `<span class="material-icons tab-icon">${icon}</span><span class="tab-title">${title}</span>`;
        tab.addEventListener('click', (e) => { e.stopPropagation(); ctx.restoreWindow(id); });
        container.appendChild(tab);
      }
      tab.style.opacity = '1';
      tab.style.pointerEvents = 'auto';
      const tabRect = tab.getBoundingClientRect();
      if (obj.isFullscreen) ctx.exitFullscreen(id);
      obj.minimized = true;
      obj.prevRect = { left: obj.element.style.left, top: obj.element.style.top, width: obj.element.style.width, height: obj.element.style.height };
      const dragLine = obj.element.querySelector('.window-drag-line');
      dragLine?.classList.remove('fullscreen-handle');
      obj.element.style.transition = 'left 0.25s cubic-bezier(0.2,0,0,1), top 0.25s cubic-bezier(0.2,0,0,1), width 0.25s cubic-bezier(0.2,0,0,1), height 0.25s cubic-bezier(0.2,0,0,1), opacity 0.2s';
      obj.element.style.left = tabRect.left + 'px';
      obj.element.style.top = tabRect.top + 'px';
      obj.element.style.width = tabRect.width + 'px';
      obj.element.style.height = tabRect.height + 'px';
      obj.element.style.opacity = '0';
      setTimeout(() => {
        obj.element.style.display = 'none';
        obj.element.style.transition = '';
        obj.element.style.opacity = '';
      }, 250);
      ctx.updateWindowCounter();
      ctx.updateTaskbarFullscreen();
    };

ctx.addMinimizedTab = function addMinimizedTab(windowObj) {
      const container = document.getElementById('minimized-windows');
      const app = ctx.state.installedApps.get(windowObj.appType);
      const icon = app ? app.icon : 'apps';
      const title = ctx.getAppDisplayName(windowObj.appType);
      const tab = document.createElement('div');
      tab.className = 'minimized-tab';
      tab.dataset.windowId = windowObj.id;
      tab.innerHTML = `<span class="material-icons tab-icon">${icon}</span><span class="tab-title">${title}</span>`;
      tab.addEventListener('click', (e) => { e.stopPropagation(); ctx.restoreWindow(windowObj.id); });
      container.appendChild(tab);
    };

ctx.removeMinimizedTab = function removeMinimizedTab(windowId) {
      const tab = document.querySelector(`.minimized-tab[data-window-id="${windowId}"]`);
      if (tab) tab.remove();
    };

ctx.restoreWindow = function restoreWindow(id) {
      const obj = ctx.state.windows.get(id);
      if (!obj || !obj.minimized) return;
      const tab = document.querySelector(`.minimized-tab[data-window-id="${id}"]`);
      if (!tab) return;
      const tabRect = tab.getBoundingClientRect();
      obj.minimized = false;
      obj.element.style.display = 'flex';
      obj.element.style.transition = 'none';
      obj.element.style.width = tabRect.width + 'px';
      obj.element.style.height = tabRect.height + 'px';
      obj.element.style.left = tabRect.left + 'px';
      obj.element.style.top = tabRect.top + 'px';
      obj.element.style.opacity = '0';
      obj.element.style.zIndex = ++ctx.state.nextZIndex;
      const dragLine = obj.element.querySelector('.window-drag-line');
      dragLine?.classList.remove('fullscreen-handle');
      requestAnimationFrame(() => {
        obj.element.style.transition = 'left 0.25s cubic-bezier(0.2,0,0,1), top 0.25s cubic-bezier(0.2,0,0,1), width 0.25s cubic-bezier(0.2,0,0,1), height 0.25s cubic-bezier(0.2,0,0,1), opacity 0.2s';
        obj.element.style.width = obj.prevRect?.width || '400px';
        obj.element.style.height = obj.prevRect?.height || '350px';
        obj.element.style.left = obj.prevRect?.left || '100px';
        obj.element.style.top = obj.prevRect?.top || '80px';
        obj.element.style.opacity = '1';
      });
      setTimeout(() => { obj.element.style.transition = ''; }, 250);
      ctx.removeMinimizedTab(id);
      ctx.updateWindowCounter();
      ctx.updateTaskbarFullscreen();
    };

ctx.focusOrCreate = function focusOrCreate(app, intent) {
      for (let [id, obj] of ctx.state.windows) {
        if (obj.appType === app && !obj.minimized) { ctx.bringToFront(obj.element); return; }
      }
      for (let [id, obj] of ctx.state.windows) {
        if (obj.appType === app && obj.minimized) { ctx.restoreWindow(id); return; }
      }
      if (ctx.state.installedApps.has(app)) {
        ctx.createWindow(app, null, intent);
      } else {
        console.warn('Приложение не найдено:', app);
      }
    };

ctx.updateWindowCounter = function updateWindowCounter() {
      const openWindows = Array.from(ctx.state.windows.values()).filter(obj => !obj.minimized);
      document.getElementById('window-count-text').textContent = openWindows.length;
    };
}

export function initializeWindows(ctx) {
}
