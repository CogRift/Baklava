export function createCoreThemeApp(ctx) {
  return { id: 'core-theme', name: 'Theme', hidden: true, tiles: [
    {
      id: 'theme_toggle',
      label: 'Тёмная тема',
      icon: 'dark_mode',
      type: 'switch',
      action: () => {
        const isDark = !document.body.classList.contains('dark-theme');
        document.body.classList.toggle('dark-theme', isDark);
        localStorage.setItem('android16-theme', isDark ? 'dark' : 'light');
        ctx.applyWallpaper();
        ctx.applyAccentColor(ctx.state.accentColor);
        const tile = ctx.state.tiles.find(t => t.id === 'theme_toggle');
        if (tile) {
          tile.active = isDark;
          ctx.renderTiles();
          localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles));
        }
      }
    }
  ]};
}
