export function registerWidgets(ctx) {
ctx.createWidgetWindow = function createWidgetWindow(widgetId, posX = 200, posY = 200) {
      const def = ctx.state.widgets.get(widgetId);
      if (!def) return;
      const id = `widget-${widgetId}-${Date.now()}`;
      const win = document.createElement('div');
      win.className = 'app-window widget-window';
      win.dataset.widgetId = widgetId;
      win.dataset.id = id;
      win.style.width = '280px';
      win.style.height = '200px';
      win.style.left = posX + 'px';
      win.style.top = posY + 'px';
      win.style.zIndex = ++ctx.state.nextZIndex;
      win.style.background = 'transparent';
      win.style.border = 'none';
      win.style.boxShadow = 'none';


      const content = document.createElement('div');
      content.className = 'window-content';
      content.style.background = 'transparent';
      if (typeof def.content === 'function') {
        const widgetContent = def.content();
        if (typeof widgetContent === 'string') content.innerHTML = widgetContent;
        else if (widgetContent instanceof Node) content.appendChild(widgetContent);
      } else if (def.html) {
        content.innerHTML = def.html;
      }
      win.appendChild(content);


      const closeBtn = document.createElement('div');
      closeBtn.className = 'widget-window-close';
      closeBtn.innerHTML = '<span class="material-icons">close</span>';
      closeBtn.onclick = (e) => {
        e.stopPropagation();
        ctx.closeWidgetWindow(id);
      };
      win.appendChild(closeBtn);


      ctx.windowsLayer.appendChild(win);
      ctx.state.widgetInstances.set(id, { element: win, widgetId });


      ctx.makeWindowDraggable(win, win); // весь виджет можно таскать
      ctx.makeResizable(win, null); // добавим ресайз хендл позже, если нужно


      return id;
    };

ctx.closeWidgetWindow = function closeWidgetWindow(id) {
      const obj = ctx.state.widgetInstances.get(id);
      if (!obj) return;
      obj.element.remove();
      ctx.state.widgetInstances.delete(id);
    };
}

export function initializeWidgets(ctx) {
ctx.preinstalledApps.forEach(app => ctx.state.installedApps.set(app.id, app));

ctx.preinstalledAppIds = new Set(ctx.preinstalledApps.map(app => app.id));

ctx.preinstalledApps.forEach(app => {
  if (app.tiles) window.registerAppTiles(app.id, app.tiles);
});

window.registerWidget = function(widgetDef) {
      ctx.state.widgets.set(widgetDef.id, widgetDef);
    };


}
