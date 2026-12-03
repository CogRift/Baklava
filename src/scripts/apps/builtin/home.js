export function createHomeApp(ctx) {
  let root = null;
  let iconGrid = null;
  let widget = null;

  const createIcon = app => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'desktop-icon';
    button.dataset.app = app.id;
    button.draggable = true;
    button.setAttribute('aria-label', 'Открыть приложение ' + app.name);

    const glyph = document.createElement('span');
    glyph.className = 'material-icons';
    glyph.textContent = app.icon || 'apps';
    glyph.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'desktop-icon-label';
    label.textContent = app.name;

    button.append(glyph, label);
    ctx.attachIconHandlers?.(button);
    return button;
  };

  const updateClock = () => {
    if (!widget) return;
    const now = new Date();
    const time = widget.querySelector('#widget-time');
    const date = widget.querySelector('#widget-date');
    if (time) time.textContent = now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (date) date.textContent = now.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'long' });
  };

  const renderIcons = apps => {
    if (!iconGrid) return;
    const fragment = document.createDocumentFragment();
    apps.filter(app => !app.hidden && app.id !== 'desktop').forEach(app => fragment.appendChild(createIcon(app)));
    iconGrid.replaceChildren(fragment);
  };

  const mount = host => {
    if (root && root.isConnected) return root;

    root = document.createElement('main');
    root.className = 'home-app';
    root.setAttribute('aria-label', 'Рабочий стол');

    const content = document.createElement('div');
    content.className = 'home-app-content';

    widget = document.createElement('section');
    widget.id = 'widget';
    widget.className = 'home-clock-widget';
    widget.setAttribute('aria-label', 'Часы');

    const widgetLabel = document.createElement('div');
    widgetLabel.className = 'home-widget-label';
    const widgetIcon = document.createElement('span');
    widgetIcon.className = 'material-icons';
    widgetIcon.textContent = 'schedule';
    const widgetTitle = document.createElement('span');
    widgetTitle.textContent = 'Сейчас';
    widgetLabel.append(widgetIcon, widgetTitle);

    const clock = document.createElement('div');
    clock.id = 'widget-time';
    clock.className = 'home-widget-time';
    clock.textContent = '--:--';

    const date = document.createElement('div');
    date.id = 'widget-date';
    date.className = 'home-widget-date';

    const resize = document.createElement('div');
    resize.className = 'widget-resize-handle';
    resize.setAttribute('aria-label', 'Изменить размер виджета');

    widget.append(widgetLabel, clock, date, resize);

    iconGrid = document.createElement('div');
    iconGrid.className = 'desktop-icons';
    iconGrid.id = 'desktop-icons';

    content.append(widget, iconGrid);
    root.appendChild(content);
    host.replaceChildren(root);

    ctx.widget = widget;
    if (ctx.makeDraggable) ctx.makeDraggable(widget, root, false);
    if (ctx.makeResizable) ctx.makeResizable(widget, resize, false);
    updateClock();
    renderIcons([...ctx.state.installedApps.values()]);
    return root;
  };

  return {
    id: 'desktop',
    name: 'Рабочий стол',
    icon: 'grid_view',
    hidden: true,
    mount,
    renderIcons,
    updateClock,
    unmount() {
      root?.remove();
      root = null;
      iconGrid = null;
      widget = null;
    }
  };
}
