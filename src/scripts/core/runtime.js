import { createSystemAPI } from './system-api.js';
import { createInitialState } from './state.js';

export function registerCore(ctx) {
ctx.appErrors = new Map();
ctx.recordAppFailure = function recordAppFailure(appId, error) {
  const message = error instanceof Error ? error.message : String(error || 'Неизвестная ошибка');
  ctx.appErrors.set(appId, { message, time: Date.now() });
  window.BaklavaAppErrors = Object.fromEntries(ctx.appErrors.entries());
  console.error('[Baklava:app] ' + appId + ': ' + message, error);
};

ctx.attachIconHandlers = function attachIconHandlers(icon) {
      let mouseDragged = false;
      icon.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'app', id: icon.dataset.app }));
        document.getElementById('uninstall-dropzone').classList.add('active');
        icon.style.opacity = '0.5';
        mouseDragged = false;
      });
      icon.addEventListener('dragend', (e) => {
        document.getElementById('uninstall-dropzone').classList.remove('active');
        icon.style.opacity = '';
        mouseDragged = true;
        setTimeout(() => { mouseDragged = false; }, 100);
      });
      icon.addEventListener('click', (e) => {
  if (mouseDragged) {
    mouseDragged = false;
    return;
  }
  const rect = icon.getBoundingClientRect();
  ctx.focusOrCreate(icon.dataset.app, null, rect);
});


      let longPressTimer = null;
      let isDragging = false;
      let cloneIcon = null;
      let startX = 0, startY = 0;
      let currentDropTarget = null;
      let touchMoved = false;
      let touchEnded = false;


      const clearLongPress = () => {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
      };


      const onTouchStart = (e) => {
        const touch = e.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        touchMoved = false;
        touchEnded = false;
        isDragging = false;
        longPressTimer = setTimeout(() => {
          if (!touchMoved) {
            isDragging = true;
            cloneIcon = icon.cloneNode(true);
            cloneIcon.style.position = 'fixed';
            cloneIcon.style.zIndex = '1000';
            cloneIcon.style.pointerEvents = 'none';
            cloneIcon.style.opacity = '0.8';
            cloneIcon.style.transform = 'scale(1.1)';
            cloneIcon.style.left = (startX - 48) + 'px';
            cloneIcon.style.top = (startY - 48) + 'px';
            document.body.appendChild(cloneIcon);
            icon.style.opacity = '0.3';
            document.getElementById('uninstall-dropzone').classList.add('active');
          }
        }, 500);
      };


      const onTouchMove = (e) => {
        touchMoved = true;
        clearLongPress();
        if (!isDragging || !cloneIcon) return;
        e.preventDefault();
        const touch = e.touches[0];
        cloneIcon.style.left = (touch.clientX - 48) + 'px';
        cloneIcon.style.top = (touch.clientY - 48) + 'px';


        const elemUnder = document.elementFromPoint(touch.clientX, touch.clientY);
        if (elemUnder) {
          const dropZone = elemUnder.closest('#uninstall-dropzone');
          if (dropZone) {
            currentDropTarget = dropZone;
            dropZone.classList.add('active');
          } else {
            if (currentDropTarget) currentDropTarget.classList.remove('active');
            currentDropTarget = null;
          }
        }
      };


      const onTouchEnd = (e) => {
        clearLongPress();
        touchEnded = true;


        if (isDragging) {
          if (cloneIcon) { cloneIcon.remove(); cloneIcon = null; }
          icon.style.opacity = '';
          document.getElementById('uninstall-dropzone').classList.remove('active');
          if (currentDropTarget) {
            currentDropTarget.classList.remove('active');
            const appId = icon.dataset.app;
            if (ctx.state.installedApps.has(appId) && !ctx.preinstalledApps.some(a => a.id === appId)) {
              ctx.state.installedApps.delete(appId);
              ctx.fs.removeApp(appId);
              ctx.SystemAPI.getComponent('desktop')?.renderIcons(Array.from(ctx.state.installedApps.values()));
              ctx.renderAppDrawer();
            }
          } else {
            const touch = e.changedTouches[0];
            const desktopEl = document.getElementById('desktop');
            const rect = desktopEl.getBoundingClientRect();
            let x = touch.clientX - rect.left - 48;
            let y = touch.clientY - rect.top - 48;
            x = ctx.snapToGrid(x);
            y = ctx.snapToGrid(y);
            x = Math.max(0, Math.min(x, rect.width - 96));
            y = Math.max(0, Math.min(y, rect.height - 96));
            icon.style.left = x + 'px';
            icon.style.top = y + 'px';
          }
          isDragging = false;
        } else {
          if (!touchMoved) {
            setTimeout(() => { if (!isDragging) { ctx.focusOrCreate(icon.dataset.app); } }, 10);
          }
        }
      };


      const onTouchCancel = () => {
        clearLongPress();
        if (cloneIcon) cloneIcon.remove();
        icon.style.opacity = '';
        document.getElementById('uninstall-dropzone').classList.remove('active');
        isDragging = false;
      };


      icon.addEventListener('touchstart', onTouchStart, { passive: false });
      icon.addEventListener('touchmove', onTouchMove, { passive: false });
      icon.addEventListener('touchend', onTouchEnd);
      icon.addEventListener('touchcancel', onTouchCancel);
    };
}

export function initializeCore(ctx) {
ctx.isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

ctx.SystemAPI = createSystemAPI(ctx);

ctx.GRID_SIZE = 120;

window.liveWallpaperProviders = new Map();

window.currentLiveProvider = null;

window.liveWallpaperInterval = null;

ctx.state = createInitialState();

window.availableTiles = [];

window.registerAppTiles = function(appId, tiles) {
  if (!tiles || !tiles.length) return;
  if (!ctx.state.appTilesMap.has(appId)) ctx.state.appTilesMap.set(appId, []);
  const owned = ctx.state.appTilesMap.get(appId);
  tiles.forEach(tile => {
    // Запоминаем id плитки за приложением (для удаления)
    if (!owned.includes(tile.id)) {
      owned.push(tile.id);
    }
    // Добавляем плитку в глобальный список, если её там ещё нет
    if (!window.availableTiles.some(t => t.id === tile.id)) {
      window.availableTiles.push(tile);
    }
  });
  try { localStorage.setItem('appTilesMap', JSON.stringify(Array.from(ctx.state.appTilesMap.entries()))); } catch (error) { console.warn('[Baklava] Не удалось сохранить реестр плиток', error); }
  if (typeof ctx.renderTileEditor === 'function') ctx.renderTileEditor();
  if (typeof ctx.renderTiles === 'function') ctx.renderTiles();
};

window.unregisterAppTiles = function(appId) {
  if (!ctx.state.appTilesMap.has(appId)) return;
  const tileIds = ctx.state.appTilesMap.get(appId);
  window.availableTiles = window.availableTiles.filter(t => !tileIds.includes(t.id));
  ctx.state.appTilesMap.delete(appId);
  try { localStorage.setItem('appTilesMap', JSON.stringify(Array.from(ctx.state.appTilesMap.entries()))); } catch (error) { console.warn('[Baklava] Не удалось сохранить реестр плиток', error); }
  if (typeof ctx.renderTileEditor === 'function') ctx.renderTileEditor();
  if (typeof ctx.renderTiles === 'function') ctx.renderTiles();
};

ctx.body = document.body;
ctx.desktop = document.getElementById('desktop');
ctx.windowsLayer = document.getElementById('windows-layer');

ctx.qsPanel = document.getElementById('qs-panel');
ctx.notifPanel = document.getElementById('notif-panel');
ctx.shadeOverlay = document.getElementById('shade-overlay');

ctx.appDrawer = document.getElementById('app-drawer');
ctx.appDrawerOverlay = document.getElementById('app-drawer-overlay');


ctx.brightnessOverlay = document.getElementById('brightness-overlay');
ctx.contextMenu = document.getElementById('context-menu');

ctx.statusBar = document.getElementById('status-bar');

ctx.taskbar = document.getElementById('taskbar');
}
