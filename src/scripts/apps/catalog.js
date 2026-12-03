import { createBuiltinApps } from './builtin/index.js';

export async function initializeApps(ctx) {
  const descriptors = createBuiltinApps(ctx);
  const loaded = [];
  const failures = [];

  ctx.preinstalledApps = [];
  ctx.preinstalledAppIds = new Set();

  for (const descriptor of descriptors) {
    try {
      if (descriptor.id === 'desktop' || descriptor.hidden) {
        const definition = await descriptor.load();
        const app = { ...descriptor, ...definition, load: null, isBuiltin: true };
        loaded.push(app);
        if (app.id === 'desktop') ctx.homeApp = app;
      } else {
        loaded.push(descriptor);
      }
    } catch (error) {
      failures.push({ id: descriptor.id, error });
      ctx.recordAppFailure?.(descriptor.id, error);
      console.warn('[Baklava] Встроенное приложение пропущено: ' + descriptor.id, error);
    }
  }

  for (const app of loaded) {
    ctx.preinstalledApps.push(app);
    ctx.preinstalledAppIds.add(app.id);
    ctx.state.installedApps.set(app.id, app);
  }

  ctx.appLoadFailures = failures;
}
