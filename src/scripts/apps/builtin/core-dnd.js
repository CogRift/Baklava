export function createCoreDndApp(ctx) {
  return { id: 'core-dnd', name: 'Не беспокоить', hidden: true, tiles: [
    {
      id: 'dnd',
      label: 'Не беспокоить',
      icon: 'do_not_disturb_on',
      type: 'switch',
      action: () => {
        const tile = ctx.state.tiles.find(t => t.id === 'dnd');
        if (tile) {
          ctx.state.notificationsEnabled = !tile.active;
          try { localStorage.setItem('notifications-enabled', String(ctx.state.notificationsEnabled)); } catch {}
          try { localStorage.setItem('tiles', JSON.stringify(ctx.state.tiles)); } catch {}
          ctx.renderTiles?.();
          ctx.renderNotifications?.();
        }
      }
    }
  ]};
}
