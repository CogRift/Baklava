export function registerQuickSettings(ctx) {
ctx.renderTiles = function renderTiles() { ctx.SystemAPI.getComponent('qsPanel')?.render(ctx.state.tiles); };

ctx.handleDrop = function handleDrop(e) {
      e.preventDefault();
      const target = e.currentTarget;
      const targetType = target.id === 'active-tiles-editor' ? 'active' : 'available';
      const raw = e.dataTransfer.getData('text/plain');
      if (!raw) return;
      const data = JSON.parse(raw);
      if (targetType === 'active' && data.type === 'available') {
        if (!ctx.state.tiles.some(t => t.id === data.id)) {
          const dropIndex = ctx.getDropIndex(e, target);
          const newTile = { ...data.tile, active: false, width: 'normal' };
          if (dropIndex === -1) ctx.state.tiles.push(newTile);
          else ctx.state.tiles.splice(dropIndex, 0, newTile);
        }
      } else if (targetType === 'available' && data.type === 'active') {
        ctx.state.tiles.splice(data.index, 1);
      } else if (targetType === 'active' && data.type === 'active') {
        const from = data.index;
        const to = ctx.getDropIndex(e, target);
        if (from !== to && to !== -1) {
          const moved = ctx.state.tiles.splice(from, 1)[0];
          ctx.state.tiles.splice(to, 0, moved);
        }
      }
      ctx.renderTileEditor();
      ctx.renderTiles();
      localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles));
    };

ctx.getDropIndex = function getDropIndex(e, container) {
  const children = [...container.children].filter(child => child.classList.contains('tile'));
  if (!children.length) return 0;

  const rows = [];
  children.forEach((element, index) => {
    const rect = element.getBoundingClientRect();
    let row = rows.find(candidate => Math.abs(candidate.top - rect.top) <= Math.max(8, rect.height * 0.25));
    if (!row) {
      row = { top: rect.top, bottom: rect.bottom, height: rect.height, items: [] };
      rows.push(row);
    }
    row.top = Math.min(row.top, rect.top);
    row.bottom = Math.max(row.bottom, rect.bottom);
    row.items.push({ index, left: rect.left, centerX: rect.left + rect.width / 2 });
  });

  rows.sort((a, b) => a.top - b.top);
  rows.forEach(row => row.items.sort((a, b) => a.left - b.left));

  for (const row of rows) {
    if (e.clientY < row.top - row.height * 0.2) return row.items[0].index;
    if (e.clientY <= row.bottom + row.height * 0.2) {
      const before = row.items.find(item => e.clientX < item.centerX);
      return before ? before.index : row.items[row.items.length - 1].index + 1;
    }
  }
  return children.length;
};

ctx.renderTileEditor = function renderTileEditor() {
  const activeCont = document.getElementById('active-tiles-editor');
  const availCont = document.getElementById('available-tiles-editor');
  activeCont.innerHTML = '';
  availCont.innerHTML = '';
  [activeCont, availCont].forEach(c => {
    if (c.dataset.dropHandlersBound === 'true') return;
    c.addEventListener('dragover', e => e.preventDefault());
    c.addEventListener('drop', ctx.handleDrop);
    c.dataset.dropHandlersBound = 'true';
  });

  ctx.state.tiles.forEach((tile, idx) => {
    const el = document.createElement('div');
    el.className = 'tile';
    el.style.width = tile.width === 'half' ? '64px' : '140px';
    el.classList.toggle('half', tile.width === 'half');
    el.draggable = true;
    el.dataset.index = idx;
    el.dataset.type = 'active';
    el.dataset.id = tile.id;

    el.innerHTML = `
      <div class="tile-icon-wrapper">
        <span class="material-icons">${tile.icon}</span>
      </div>
      <div class="tile-body">
        <span class="tile-text">${tile.label}</span>
      </div>
      <div class="tile-resize-lever"></div>
    `;

    let dragStarted = false;
    el.title = 'Нажмите, чтобы удалить плитку';
    el.addEventListener('click', e => {
      if (dragStarted || (ctx.tileEditorDragAt && Date.now() - ctx.tileEditorDragAt < 350) || e.target.closest('.tile-resize-lever')) return;
      const currentIndex = Number(el.dataset.index);
      if (!ctx.state.tiles[currentIndex] || ctx.state.tiles[currentIndex].id !== tile.id) return;
      ctx.state.tiles.splice(currentIndex, 1);
      localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles));
      ctx.renderTileEditor();
      ctx.renderTiles();
    });
    el.addEventListener('dragstart', e => {
      dragStarted = true;
      e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'active', index: idx, id: tile.id }));
      el.style.opacity = '0.5';
    });
    el.addEventListener('dragend', () => {
      dragStarted = false;
      ctx.tileEditorDragAt = Date.now();
      el.style.opacity = '';
    });

    const lever = el.querySelector('.tile-resize-lever');
    let dragging = false, startX, startW;
    const startResize = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (dragging) return;
      dragging = true;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      startX = clientX;
      startW = el.offsetWidth;
      el.classList.add('resizing');
      const onDrag = (e) => {
        if (!dragging) return;
        e.preventDefault();
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const w = startW + clientX - startX;
        tile.width = w < 120 ? 'half' : 'normal';
        el.style.width = tile.width === 'half' ? '64px' : '140px';
        el.classList.toggle('half', tile.width === 'half');
      };
      const onDragEnd = () => {
        dragging = false;
        el.classList.remove('resizing');
        renderTileEditor();
        ctx.renderTiles();
        localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles));
        window.removeEventListener('mousemove', onDrag);
        window.removeEventListener('touchmove', onDrag);
        window.removeEventListener('mouseup', onDragEnd);
        window.removeEventListener('touchend', onDragEnd);
      };
      window.addEventListener('mousemove', onDrag);
      window.addEventListener('touchmove', onDrag, {passive: false});
      window.addEventListener('mouseup', onDragEnd);
      window.addEventListener('touchend', onDragEnd);
    };
    lever.addEventListener('mousedown', startResize);
    lever.addEventListener('touchstart', startResize, {passive: false});
    activeCont.appendChild(el);
  });

  window.availableTiles.forEach(tileDef => {
    if (!ctx.state.tiles.some(t => t.id === tileDef.id)) {
      const el = document.createElement('div');
      el.className = 'tile';
      el.style.width = '140px';
      el.draggable = true;
      el.dataset.type = 'available';
      el.dataset.id = tileDef.id;
      el.innerHTML = `
        <div class="tile-icon-wrapper">
          <span class="material-icons">${tileDef.icon}</span>
        </div>
        <div class="tile-body">
          <span class="tile-text">${tileDef.label}</span>
        </div>
      `;
      el.addEventListener('dragstart', e => {
        e.dataTransfer.setData('text/plain', JSON.stringify({ type: 'available', id: tileDef.id, tile: tileDef }));
        el.style.opacity = '0.5';
      });
      el.addEventListener('dragend', e => { el.style.opacity = ''; });
      availCont.appendChild(el);
    }
  });
};

ctx.animatePanelOpen = function animatePanelOpen(panel) {
  return new Promise(resolve => {
    if (panel.classList.contains('opening') || panel.classList.contains('closing')) return resolve();
    panel.classList.remove('closing');
    panel.style.display = 'block';
    ctx.shadeOverlay.classList.add('active');
    panel.style.opacity = '';
    panel.style.transform = '';
    panel.classList.add('opening');
    const onFinish = () => {
      panel.classList.remove('opening');
      panel.style.opacity = '1';
      panel.style.transform = 'perspective(800px) rotateY(0deg) translateX(0) translateY(0) scale(1)';
      panel.removeEventListener('animationend', onFinish);
      resolve();
    };
    panel.addEventListener('animationend', onFinish, { once: true });
  });
};

ctx.animatePanelClose = function animatePanelClose(panel) {
  return new Promise(resolve => {
    if (panel.classList.contains('opening') || panel.classList.contains('closing')) return resolve();
    panel.classList.add('closing');
    const onFinish = () => {
      panel.classList.remove('closing');
      panel.style.display = 'none';
      panel.style.opacity = '';
      panel.style.transform = '';
      if (ctx.qsPanel.style.display === 'none' && ctx.notifPanel.style.display === 'none') {
        ctx.shadeOverlay.classList.remove('active');
      }
      panel.removeEventListener('animationend', onFinish);
      resolve();
    };
    panel.addEventListener('animationend', onFinish, { once: true });
  });
};

ctx.hidePanelInstantly = function hidePanelInstantly(panel) {
  panel.classList.remove('opening', 'closing');
  panel.style.display = 'none';
  panel.style.opacity = '';
  panel.style.transform = '';
};

ctx.openQSOnly = function openQSOnly() {
  // Мгновенно скрываем другую панель, если она видна
  if (ctx.notifPanel.style.display === 'block') {
    ctx.hidePanelInstantly(ctx.notifPanel);
  }
  // Сбрасываем редактор
  ctx.qsPanel.classList.remove('qs-edit-mode');
  ctx.renderTiles();
  // Если панель уже открыта – ничего не делаем
  if (ctx.qsPanel.style.display === 'block') return;
  // Запускаем открытие
  ctx.animatePanelOpen(ctx.qsPanel);
};

ctx.openNotifOnly = function openNotifOnly() {
  if (ctx.qsPanel.style.display === 'block') {
    ctx.hidePanelInstantly(ctx.qsPanel);
  }
  ctx.renderNotifications();
  if (ctx.notifPanel.style.display === 'block') return;
  ctx.animatePanelOpen(ctx.notifPanel);
};

ctx.closeAllShade = function closeAllShade() {
  ctx.hidePanelInstantly(ctx.qsPanel);
  ctx.hidePanelInstantly(ctx.notifPanel);
  ctx.shadeOverlay.classList.remove('active');
  ctx.qsPanel.classList.remove('qs-edit-mode');
};
}

export function initializeQuickSettings(ctx) {
ctx.SystemAPI.initDefaultComponents();

document.getElementById('close-qs').onclick = ctx.closeAllShade;

document.getElementById('close-notif').onclick = ctx.closeAllShade;

ctx.shadeOverlay.onclick = ctx.closeAllShade;

document.getElementById('qs-settings-btn').onclick = () => { ctx.closeAllShade(); ctx.focusOrCreate('settings'); };

const brightnessSlider = document.getElementById('brightness-slider');
const brightnessValue = document.getElementById('brightness-value');
if (brightnessSlider) {
  brightnessSlider.value = String(ctx.state.brightness ?? 80);
  if (brightnessValue) brightnessValue.textContent = brightnessSlider.value + '%';
  brightnessSlider.oninput = event => {
    const value = Number(event.target.value);
    ctx.state.brightness = value;
    if (brightnessValue) brightnessValue.textContent = value + '%';
    ctx.brightnessOverlay.style.opacity = String((100 - value) / 100 * 0.6);
    try { localStorage.setItem('brightness', String(value)); }
    catch (error) { console.warn('[Baklava] Не удалось сохранить яркость', error); }
  };
  ctx.brightnessOverlay.style.opacity = String((100 - ctx.state.brightness) / 100 * 0.6);
}

ctx.unifiedPill = document.getElementById('unified-pill');

ctx.notifIndicator = document.getElementById('notif-indicator');

if (ctx.unifiedPill) {
  ctx.unifiedPill.addEventListener('click', (e) => {


      ctx.openNotifOnly();


  });
}

const statusPill = document.getElementById('status-pill');
if (statusPill) {
  statusPill.addEventListener('click', ctx.openQSOnly);
  statusPill.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      ctx.openQSOnly();
    }
  });
}
}
