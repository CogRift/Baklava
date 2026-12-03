export async function initializeStartup(ctx) {
  const preferences = ctx.state.systemPreferences || {};
  document.documentElement.style.setProperty('--ui-scale', (preferences.displayScale || 100) / 100);
  document.documentElement.style.setProperty('--text-scale', (preferences.textScale || 100) / 100);
  document.documentElement.classList.toggle('high-contrast', Boolean(preferences.highContrast));
  document.documentElement.classList.toggle('reduced-motion', Boolean(preferences.reducedMotion));
  const brightness = document.getElementById('brightness-overlay');
  if (brightness && Number.isFinite(ctx.state.brightness)) brightness.style.opacity = String((100 - ctx.state.brightness) / 100 * 0.6);

  ctx.initBattery?.();
  ctx.updateClocks?.();
  window.setInterval(() => ctx.updateClocks?.(), 1000);

  const resizeWorkspace = () => {
    const bounds = ctx.desktop?.getBoundingClientRect();
    if (!bounds) return;

    ctx.state.windows.forEach(windowState => {
      const element = windowState.element;
      if (!element?.isConnected || windowState.minimized) return;
      if (windowState.isFullscreen) {
        element.style.left = bounds.left + 'px';
        element.style.top = bounds.top + 'px';
        element.style.width = bounds.width + 'px';
        element.style.height = bounds.height + 'px';
        return;
      }

      const width = Math.min(element.getBoundingClientRect().width, bounds.width);
      const height = Math.min(element.getBoundingClientRect().height, bounds.height);
      const left = Math.max(bounds.left, Math.min(element.getBoundingClientRect().left, bounds.right - width));
      const top = Math.max(bounds.top, Math.min(element.getBoundingClientRect().top, bounds.bottom - height));
      element.style.width = width + 'px';
      element.style.height = height + 'px';
      element.style.left = left + 'px';
      element.style.top = top + 'px';
    });
  };

  let resizeFrame = 0;
  window.addEventListener('resize', () => {
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      resizeWorkspace();
    });
  });


  ctx.editTilesBtn = document.getElementById('edit-tiles-btn');
  ctx.backFromEditorBtn = document.getElementById('back-from-editor');

  ctx.editTilesBtn?.addEventListener('click', event => {
    event.preventDefault();
    ctx.qsPanel?.classList.add('qs-edit-mode');
    requestAnimationFrame(() => ctx.renderTileEditor?.());
  });

  ctx.backFromEditorBtn?.addEventListener('click', event => {
    event.preventDefault();
    ctx.qsPanel?.classList.remove('qs-edit-mode');
    ctx.renderTiles?.();
  });

  window.state = ctx.state;
  window.renderNotifications = (...args) => ctx.renderNotifications?.(...args);
  window.renderTiles = (...args) => ctx.renderTiles?.(...args);
  window.closeAllShade = (...args) => ctx.closeAllShade?.(...args);
  window.openQSOnly = (...args) => ctx.openQSOnly?.(...args);
  window.openNotifOnly = (...args) => ctx.openNotifOnly?.(...args);

  await ctx.bootSequence?.();
}
