import { createGroup, createToggle, createNote, persistValue } from '../controls.js';

export function renderPage(ctx, root) {
  const dndTile = ctx.state.tiles.find(item => item.id === 'dnd');

  const notifications = createGroup(root, 'Уведомления Baklava');
  createToggle(
    notifications,
    'Показывать уведомления',
    'Включает или скрывает уведомления во внутренней панели Baklava',
    ctx.state.notificationsEnabled,
    value => {
      ctx.state.notificationsEnabled = value;
      if (dndTile) dndTile.active = !value;
      persistValue('notifications-enabled', value);
      persistValue('tiles', JSON.stringify(ctx.state.tiles));
      ctx.renderTiles?.();
      ctx.renderNotifications?.();
    }
  );

  const dnd = createGroup(root, 'Режим «Не беспокоить»');
  createToggle(
    dnd,
    'Не беспокоить',
    'Скрывает уведомления Baklava до повторного отключения режима',
    Boolean(dndTile?.active),
    value => {
      if (dndTile) dndTile.active = value;
      ctx.state.notificationsEnabled = !value;
      persistValue('notifications-enabled', !value);
      persistValue('tiles', JSON.stringify(ctx.state.tiles));
      ctx.renderTiles?.();
      ctx.renderNotifications?.();
    }
  );

  createNote(root, 'Эти параметры относятся только к уведомлениям внутри Baklava и не меняют системные уведомления браузера.', 'info');
}
