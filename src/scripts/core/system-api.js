export function createSystemAPI(ctx) {
  return {
      components: new Map(),
      registerComponent(type, implementation) { this.components.set(type, implementation); },
      getComponent(type) { return this.components.get(type) || null; },
      initDefaultComponents() {
        if (!this.getComponent('desktop')) {
          this.registerComponent('desktop', {
            renderIcons: (apps) => {
              if (ctx.homeApp && typeof ctx.homeApp.renderIcons === 'function') {
                ctx.homeApp.renderIcons(apps);
              }
            }
          });
        }


       if (!this.getComponent('qsPanel')) {
  this.registerComponent('qsPanel', {
    render: (tiles) => {
        const cont = document.getElementById('tiles-container');
        if (!cont) return;
        cont.replaceChildren();
        const definitions = new Map((window.availableTiles || []).map(tile => [tile.id, tile]));
        const validTiles = (Array.isArray(tiles) ? tiles : []).filter(tile => tile && definitions.has(tile.id));
        if (ctx.state.tiles !== validTiles && validTiles.length !== ctx.state.tiles.length) {
          ctx.state.tiles = validTiles;
          try { localStorage.setItem('tiles', JSON.stringify(validTiles)); } catch {}
        }
        validTiles.forEach((t, idx) => {
            const tileDef = definitions.get(t.id);
            const isSwitch = tileDef && tileDef.type === 'switch';
            const isApp = tileDef && tileDef.launchApp;
            const hasPopup = tileDef && typeof tileDef.overlayContent === 'function';
            const isHalf = t.width === 'half';

            const el = document.createElement('div');
            el.className = 'tile';
            if (isApp) el.classList.add('tile-app');
            else if (isSwitch) {
                el.classList.add('tile-switch');
                if (hasPopup) el.classList.add('has-popup');
            }
            if (t.active) el.classList.add('active');
            el.style.width = isHalf ? '64px' : '140px';
            el.draggable = true;
            el.dataset.index = idx;
            el.dataset.id = t.id;
            if (isHalf) el.classList.add('half');

            // Единая структура для всех плиток
            el.innerHTML = `
                <div class="tile-icon-wrapper">
                    <span class="material-icons">${tileDef.icon}</span>
                </div>
                <div class="tile-body">
                    <span class="tile-text">${tileDef.label}</span>
                </div>
            `;

            // Обработчики кликов
            el.addEventListener('click', (e) => {
                const target = e.target;

                // Half-режим: только переключение, попап не открывается
                if (isHalf) {
                    t.active = !t.active;
                    el.classList.toggle('active', t.active);
                    localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles));
                    if (typeof tileDef.action === 'function') tileDef.action();
                    return;
                }

                // Плитка с попапом (full): клик по обёртке иконки переключает, по телу — открывает попап
                if (hasPopup) {
                    if (target.closest('.tile-icon-wrapper')) {
                        t.active = !t.active;
                        el.classList.toggle('active', t.active);
                        localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles));
                        if (typeof tileDef.action === 'function') tileDef.action();
                        return;
                    }
                    if (target.closest('.tile-body')) {
    BaklavaAPI.openPopup({
        sourceElement: el,
        contentElement: tileDef.overlayContent(),
        position: 'center',          // ← автоматически рядом
        draggable: false,
        overlayStyle: { background: 'rgba(0,0,0,0.4)' },
        closeOnOverlayClick: true,
        closeOnSourceRemove: true,
        morphOptions: { duration: 0.4 }
    });
    return;
}
                    return;
                }

                // Обычный переключатель
                if (isSwitch) {
                    t.active = !t.active;
                    el.classList.toggle('active', t.active);
                    localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles));
                    if (typeof tileDef.action === 'function') tileDef.action();
                    return;
                }


                // Плитка-приложение
if (tileDef?.launchApp && tileDef.appId) {
  const rect = el.getBoundingClientRect();
  ctx.closeAllShade(); // закрываем QS перед анимацией
  // createWindow с анимацией из rect
  ctx.createWindow(tileDef.appId, null, null, rect);
  return;
}
            });

            // Долгое нажатие / ПКМ для half с попапом
            if (isHalf && hasPopup) {
                el.addEventListener('contextmenu', (e) => {
                    e.preventDefault();
                    BaklavaAPI.openPopup({
    sourceElement: el,
    contentElement: tileDef.overlayContent(), // может быть строка или узел
    position: 'center',
    draggable: false,
    overlayStyle: { background: 'rgba(0,0,0,0.4)' },
    closeOnOverlayClick: true,
    closeOnSourceRemove: true,
    morphOptions: { duration: 0.4 }
});
                });
                let pressTimer;
                el.addEventListener('touchstart', () => {
                    pressTimer = setTimeout(() => {
                        BaklavaAPI.openPopup({
    sourceElement: el,
    contentElement: tileDef.overlayContent(), // может быть строка или узел
    position: 'center',
    draggable: false,
    overlayStyle: { background: 'rgba(0,0,0,0.4)' },
    closeOnOverlayClick: true,
    closeOnSourceRemove: true,
    morphOptions: { duration: 0.4 }
});
                    }, 600);
                }, { passive: true });
                el.addEventListener('touchend', () => clearTimeout(pressTimer));
                el.addEventListener('touchmove', () => clearTimeout(pressTimer));
            }

            cont.appendChild(el);
        });
    }
  });
}


        if (!this.getComponent('notificationPanel')) {
          this.registerComponent('notificationPanel', {
            render: (notifications) => {
              const area = document.getElementById('notifications-area');
              if (!ctx.state.notificationsEnabled) { area.innerHTML = ''; return; }
              const groups = {};
              notifications.forEach(n => { if (!groups[n.app]) groups[n.app] = []; groups[n.app].push(n); });
              area.innerHTML = '';
              Object.entries(groups).forEach(([app, notifs]) => {
                const card = document.createElement('div');
                card.className = 'notification-card';
                card.innerHTML = `<span class="material-icons">${notifs[0].icon}</span><div><strong>${app}</strong><br>${notifs.length} уведомлений</div><button class="clear-group"><span class="material-icons">delete</span></button>`;
                card.onclick = (e) => { if (!e.target.closest('button')) { closeShade(); ctx.focusOrCreate(app); } };
                card.querySelector('.clear-group').onclick = e => { e.stopPropagation(); ctx.state.notifications = ctx.state.notifications.filter(n => n.app !== app); this.render(ctx.state.notifications); };
                area.appendChild(card);
              });
            }
          });
        }


        if (!this.getComponent('statusBar')) {
          this.registerComponent('statusBar', {
            updateTime: () => { document.getElementById('live-time').textContent = new Date().toLocaleTimeString('ru-RU', {hour:'2-digit', minute:'2-digit'}); },
            updateBattery: (level, charging = false) => {
              const indicator = document.getElementById('battery-indicator');
              const fill = document.getElementById('battery-level');
              const percent = document.getElementById('battery-percent');
              if (!indicator || !fill || !percent) return;
              const value = Math.max(0, Math.min(100, Number(level) || 0));
              fill.style.width = value + '%';
              percent.textContent = Math.round(value) + '%';
              indicator.style.display = 'flex';
              indicator.title = charging ? 'Батарея заряжается' : 'Уровень заряда батареи';
            }
          });
        }


        if (!this.getComponent('taskbar')) {
          this.registerComponent('taskbar', {
            updateCounter: (count) => { document.getElementById('window-count-text').textContent = `${count} ок.`; },
          });
        }
      }
    };
}
