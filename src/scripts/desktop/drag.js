export function registerDrag(ctx) {
  ctx.snapToGrid = value => Math.round(value / ctx.GRID_SIZE) * ctx.GRID_SIZE;

  ctx.makeDraggable = function makeDraggable(element, container, snap = false) {
    if (!element || !container || element.dataset.dragController === 'bound') return;
    element.dataset.dragController = 'bound';

    let pointerId = null;
    let offsetX = 0;
    let offsetY = 0;
    const start = event => {
      if (event.button !== undefined && event.button !== 0) return;
      if (event.target.closest('button, input, select, textarea, .widget-resize-handle, .tile-resize-lever')) return;
      const point = event.touches?.[0] || event;
      const rect = element.getBoundingClientRect();
      pointerId = event.pointerId ?? 'touch';
      offsetX = point.clientX - rect.left;
      offsetY = point.clientY - rect.top;
      element.classList.add('dragging');
      element.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    };

    const move = event => {
      if (pointerId === null) return;
      if (event.pointerId !== undefined && pointerId !== event.pointerId) return;
      const point = event.touches?.[0] || event;
      const bounds = container.getBoundingClientRect();
      let x = point.clientX - offsetX - bounds.left;
      let y = point.clientY - offsetY - bounds.top;
      if (snap) {
        x = ctx.snapToGrid(x);
        y = ctx.snapToGrid(y);
      }
      x = Math.max(0, Math.min(x, bounds.width - element.offsetWidth));
      y = Math.max(0, Math.min(y, bounds.height - element.offsetHeight));
      element.style.left = x + 'px';
      element.style.top = y + 'px';
    };

    const end = event => {
      if (pointerId === null) return;
      if (event?.pointerId !== undefined && pointerId !== event.pointerId) return;
      pointerId = null;
      element.classList.remove('dragging');
    };

    element.addEventListener('pointerdown', start);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  ctx.makeResizable = function makeResizable(element, handle, snap = false) {
    if (!element || !handle || handle.dataset.resizeController === 'bound') return;
    handle.dataset.resizeController = 'bound';

    let pointerId = null;
    let startX = 0, startY = 0, startWidth = 0, startHeight = 0;
    let previousTransition = '';
    const start = event => {
      if (event.button !== undefined && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      pointerId = event.pointerId ?? 'touch';
      startX = event.clientX;
      startY = event.clientY;
      startWidth = element.getBoundingClientRect().width;
      startHeight = element.getBoundingClientRect().height;
      previousTransition = element.style.transition;
      element.style.transition = 'none';
      element.classList.add('resizing');
      handle.setPointerCapture?.(event.pointerId);
    };

    const move = event => {
      if (pointerId === null || (event.pointerId !== undefined && pointerId !== event.pointerId)) return;
      let width = startWidth + event.clientX - startX;
      let height = startHeight + event.clientY - startY;
      if (snap) {
        width = ctx.snapToGrid(width);
        height = ctx.snapToGrid(height);
      }
      const viewport = ctx.desktop?.getBoundingClientRect();
      const current = element.getBoundingClientRect();
      const maxWidth = Math.max(240, (viewport?.right || innerWidth) - current.left);
      const maxHeight = Math.max(160, (viewport?.bottom || innerHeight) - current.top);
      width = Math.max(240, Math.min(width, maxWidth));
      height = Math.max(160, Math.min(height, maxHeight));
      element.style.width = width + 'px';
      element.style.height = height + 'px';
    };

    const end = event => {
      if (pointerId === null || (event?.pointerId !== undefined && pointerId !== event.pointerId)) return;
      pointerId = null;
      element.style.transition = previousTransition;
      element.classList.remove('resizing');
    };

    handle.addEventListener('pointerdown', start);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
}

export function initializeDrag() {}
