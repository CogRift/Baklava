const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const scriptsRoot = path.join(root, 'src/scripts');
const stylesRoot = path.join(root, 'src/styles');
const errors = [];

function fail(message) {
  errors.push(message);
  console.error('CHECK ERROR: ' + message);
}
function walk(dir, extension) {
  const found = [];
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walk(full, extension));
    else if (entry.isFile() && entry.name.endsWith(extension)) found.push(full);
  }
  return found;
}
function validateCss(file) {
  const source = fs.readFileSync(file, 'utf8');
  let depth = 0, quote = null, comment = false, escaped = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i], next = source[i + 1];
    if (comment) {
      if (ch === '*' && next === '/') { comment = false; i++; }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '*') { comment = true; i++; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) throw new Error('лишняя закрывающая скобка на позиции ' + i);
    }
  }
  if (comment || quote || depth !== 0) throw new Error('незакрытый CSS блок/комментарий/строка; баланс: ' + depth);
}

const buildSource = fs.readFileSync(path.join(root, 'tools/build.cjs'), 'utf8');
if (buildSource.includes("'quick-settings.css'")) fail('Старый отдельный quick-settings.css не должен участвовать в сборке');
if (fs.existsSync(path.join(stylesRoot, 'quick-settings.css'))) fail('Остался удалённый quick-settings.css');

try {
  execFileSync(process.execPath, [path.join(__dirname, 'build.cjs')], { cwd: root, stdio: 'inherit' });
} catch (error) {
  fail('Сборка standalone завершилась ошибкой: ' + error.message);
}

const jsFiles = walk(scriptsRoot, '.js');
const cssFiles = walk(stylesRoot, '.css');
for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) fail(path.relative(root, file) + ': ' + (result.stderr || result.stdout));
}
for (const file of cssFiles) {
  try { validateCss(file); }
  catch (error) { fail(path.relative(root, file) + ': ' + error.message); }
}

const builtinRoot = path.join(scriptsRoot, 'apps/builtin');
const builtinIndex = fs.readFileSync(path.join(builtinRoot, 'index.js'), 'utf8');
const builtinApps = [
  'desktop', 'core-theme', 'core-dnd', 'core-flashlight',
  'core-location', 'core-screenshot', 'core-screenrecord',
  'screenshot', 'screenrecord'
];
for (const id of builtinApps) {
  if (!builtinIndex.includes("system('" + id + "'")) fail('Системное приложение не зарегистрировано: ' + id);
}
if (builtinIndex.includes("system('core-battery'") || fs.existsSync(path.join(builtinRoot, 'core-battery.js'))) {
  fail('В системе осталась фиктивная экономия батареи');
}

const settingsPageRoot = path.join(builtinRoot, 'settings/pages');
const settingsPages = ['display.js', 'accessibility.js', 'applications.js', 'notifications.js', 'storage.js', 'system.js'];
const removedPages = ['network.js', 'connected.js', 'sound.js', 'security.js', 'accounts.js'];
for (const file of settingsPages) {
  if (!fs.existsSync(path.join(settingsPageRoot, file))) fail('Отсутствует активная страница настроек: ' + file);
}
for (const file of removedPages) {
  if (fs.existsSync(path.join(settingsPageRoot, file))) fail('Осталась фиктивная страница настроек: ' + file);
}
const settingsCatalog = fs.readFileSync(path.join(builtinRoot, 'settings/catalog.js'), 'utf8');
const settingsIds = ['display', 'accessibility', 'apps', 'notifications', 'storage', 'system'];
for (const id of settingsIds) {
  if (!settingsCatalog.includes("id: '" + id + "'")) fail('Нет активной категории настроек: ' + id);
}
for (const id of ['network', 'connected', 'sound', 'security', 'accounts']) {
  if (settingsCatalog.includes("id: '" + id + "'")) fail('Осталась фиктивная категория настроек: ' + id);
}
const settingsSource = settingsCatalog + '\n' + walk(settingsPageRoot, '.js').map(file => fs.readFileSync(file, 'utf8')).join('\n');
if (/Wi-?Fi|Bluetooth|мобильные данные|режим пол[её]та|VPN|точка доступа/i.test(settingsSource)) {
  fail('В приложении настроек остались фиктивные системные подключения');
}

const downloads = fs.readFileSync(path.join(builtinRoot, 'downloads.js'), 'utf8');
if (downloads.includes('simulateDownload') || /progress\s*\+=\s*Math\.random/.test(downloads)) fail('В загрузках осталась имитация прогресса');
const progressFiles = [
  path.join(scriptsRoot, 'core/animation.js'),
  path.join(scriptsRoot, 'core/runtime.js'),
  path.join(scriptsRoot, 'platform/startup.js'),
  path.join(root, 'src/dom/status-bar.html'),
  path.join(stylesRoot, 'foundation.css'),
  path.join(stylesRoot, 'system-ui.css'),
  path.join(stylesRoot, 'capture.css')
];
for (const file of progressFiles) {
  const source = fs.readFileSync(file, 'utf8');
  if (source.includes('ProgressAPI') || source.includes('progress-chips-container') || source.includes('progress-app-chip') || source.includes('download-progress')) {
    fail('В системе остался старый неиспользуемый менеджер прогресса: ' + path.relative(root, file));
  }
}
if (!downloads.includes('link.href = item.url') || !downloads.includes('Ссылка передана браузеру')) fail('Ссылки загрузок не передаются браузеру');
const locationSource = fs.readFileSync(path.join(builtinRoot, 'core-location.js'), 'utf8');
if (!locationSource.includes('navigator.geolocation.getCurrentPosition') || !locationSource.includes("label: 'Координаты'")) {
  fail('Плитка геолокации должна выполнять разовый запрос координат');
}
const accentApp = fs.readFileSync(path.join(builtinRoot, 'accent.js'), 'utf8');
const appearanceSource = fs.readFileSync(path.join(scriptsRoot, 'core/appearance.js'), 'utf8');
if (/colorRoles|hslToHex|tertiaryHex|secondaryHex|Expressive Colors|Material Theme Builder/.test(appearanceSource)) {
  fail('В системе остался прежний псевдо-MD3 генератор цветовых ролей');
}
if (!accentApp.includes('Акцентный цвет') || !accentApp.includes('accent-picker') || accentApp.includes('Предпросмотр компонентов')) {
  fail('Приложение акцентного цвета должно содержать простой выбор цвета без MD3-превью');
}
for (const file of ['core-screenshot.js', 'core-screenrecord.js']) {
  const tileModule = fs.readFileSync(path.join(builtinRoot, file), 'utf8');
  if (/action:\s*\(\)\s*=>\s*\{\s*\}/.test(tileModule)) fail('В плитке ' + file + ' остался пустой обработчик');
}
const quickSettings = fs.readFileSync(path.join(scriptsRoot, 'panels/quick-settings.js'), 'utf8');
if ((quickSettings.match(/panel\.addEventListener\('animationend', onFinish/g) || []).length !== 2) {
  fail('Панели быстрых настроек должны иметь по одному обработчику завершения анимации на открытие и закрытие');
}

const mainSource = fs.readFileSync(path.join(scriptsRoot, 'main.js'), 'utf8');
const startupSource = fs.readFileSync(path.join(scriptsRoot, 'platform/startup.js'), 'utf8');
const appCatalog = fs.readFileSync(path.join(scriptsRoot, 'apps/catalog.js'), 'utf8');
if (!mainSource.includes('await import(definition.source)') || !mainSource.includes('recoverWorkspace')) fail('Нет независимой загрузки модулей и резервного рабочего пространства');
if (!mainSource.includes('installFallbackAppServices') ||
    !mainSource.includes('createRecoveryWindow') ||
    !mainSource.includes('missingAppServices')) {
  fail('Резервное открытие приложений должно работать без apps/windows/intents/launcher');
}
const recoveryCss = fs.readFileSync(path.join(stylesRoot, 'interactions.css'), 'utf8');
if (!recoveryCss.includes('.app-window.recovery-window')) fail('Нет стилей резервного окна приложений');
if (!startupSource.includes('async function initializeStartup') || !startupSource.includes('await ctx.bootSequence')) fail('Startup должен ожидать завершения bootSequence');
if (startupSource.includes('registerStartup()') || mainSource.includes("register: 'registerStartup'")) fail('Startup не должен содержать пустой register-хук');
if (!appCatalog.includes('catch (error)') || !appCatalog.includes('ctx.recordAppFailure')) fail('Ошибка отдельного приложения не изолируется');

const windowManager = fs.readFileSync(path.join(scriptsRoot, 'desktop/window-manager.js'), 'utf8');
const dragModule = fs.readFileSync(path.join(scriptsRoot, 'desktop/drag.js'), 'utf8');
const moveBlock = windowManager.slice(windowManager.indexOf('ctx.makeWindowDraggable ='), windowManager.indexOf('ctx.makeFullscreenDraggable ='));
const fullscreenGestureBlock = windowManager.slice(windowManager.indexOf('ctx.makeFullscreenDraggable ='), windowManager.indexOf('ctx.enterFullscreen ='));
const resizeBlock = dragModule.slice(dragModule.indexOf('ctx.makeResizable ='));
for (const [label, block] of [['перемещение окна', moveBlock], ['изменение размера окна', resizeBlock]]) {
  if (!block.includes("addEventListener('pointerdown'") || !block.includes("addEventListener('pointermove'")) fail(label + ' должен использовать Pointer Events');
  if (/requestAnimationFrame|addEventListener\('(mousedown|mousemove|mouseup|touchstart|touchmove|touchend)'/.test(block)) fail(label + ' не должен использовать RAF или отдельные mouse/touch-обработчики');
}
if (!fullscreenGestureBlock.includes("addEventListener('pointerdown'") || /requestAnimationFrame|animating|active-gesture/.test(fullscreenGestureBlock)) fail('Ручной жест fullscreen должен быть синхронным и без анимации');
const transferBlock = windowManager.slice(0, windowManager.indexOf('export function registerWindows'));
if (!transferBlock.includes('requestAnimationFrame') || !transferBlock.includes('220ms')) fail('Для переноса dragline нужен короткий FLIP-переход');
const enterFullscreenBlock = windowManager.slice(windowManager.indexOf('ctx.enterFullscreen ='), windowManager.indexOf('ctx.exitFullscreen ='));
const exitFullscreenBlock = windowManager.slice(windowManager.indexOf('ctx.exitFullscreen ='), windowManager.indexOf('ctx.minimizeWindow ='));
if (!enterFullscreenBlock.includes('ctx.statusBar.appendChild(dragLine)') || !enterFullscreenBlock.includes('transferDragLine')) fail('Fullscreen dragline должна плавно перемещаться внутрь status bar');
if (!exitFullscreenBlock.includes('transferDragLine') || !exitFullscreenBlock.includes('fullscreenHandlePlaceholder')) fail('При выходе из fullscreen dragline должна возвращаться в окно');

const foundationCss = fs.readFileSync(path.join(stylesRoot, 'foundation.css'), 'utf8');
const handleCss = foundationCss.match(/#status-bar \.window-drag-line\.fullscreen-handle\s*\{([^}]+)\}/);
if (!/#status-bar\s*\{[^}]*z-index:\s*65/s.test(foundationCss)) fail('Status bar должен быть выше окон');
if (!handleCss || !/z-index:\s*1000/.test(handleCss[1])) fail('Dragline должна находиться поверх status bar');
if (!handleCss || !/width:\s*80px/.test(handleCss[1]) || !/height:\s*4px/.test(handleCss[1])) fail('Fullscreen dragline должна сохранять размер обычной линии');
if (!handleCss || !/background:\s*var\(--md-sys-color-outline-variant\)/.test(handleCss[1])) fail('Fullscreen dragline должна сохранять цвет обычной линии');
if (!handleCss || !/transition:\s*transform 220ms/.test(handleCss[1])) fail('Fullscreen dragline transfer должен плавно анимироваться');
const handleShadow = handleCss && handleCss[1].match(/box-shadow:\s*([^;]+);/);
const handleBorder = handleCss && handleCss[1].match(/border:\s*([^;]+);/);
if (handleShadow && handleShadow[1].trim() !== 'none') fail('Fullscreen dragline не должна иметь тень');
if (handleBorder && handleBorder[1].trim() !== '0') fail('Fullscreen dragline не должна иметь дополнительную рамку');

const desktopCss = fs.readFileSync(path.join(stylesRoot, 'desktop.css'), 'utf8');
const taskbarFullscreen = desktopCss.match(/#taskbar\.fullscreen-active\s*\{([^}]+)\}/);
if (!taskbarFullscreen || !/border-top:\s*1px solid/.test(taskbarFullscreen[1])) fail('В fullscreen должна быть нижняя линия-разделитель taskbar');
const interactionsCss = fs.readFileSync(path.join(stylesRoot, 'interactions.css'), 'utf8');
if (!/\.app-window\.dragging[^}]*transition:\s*none\s*!important/.test(interactionsCss) || !/\.app-window\.resizing[^}]*transition:\s*none\s*!important/.test(interactionsCss)) {
  fail('Ручное перемещение и изменение размера окна должны быть мгновенными');
}

const responsiveCss = fs.readFileSync(path.join(stylesRoot, 'responsive.css'), 'utf8');
if (!responsiveCss.includes('#qs-panel {') || !responsiveCss.includes('.qs-brightness-inline')) fail('Не восстановлена компактная компоновка быстрых настроек');
const shade = fs.readFileSync(path.join(root, 'src/dom/shade.html'), 'utf8');
for (const id of ['tiles-container', 'brightness-slider', 'brightness-value', 'edit-tiles-btn', 'qs-settings-btn', 'active-tiles-editor', 'available-tiles-editor']) {
  if (!shade.includes('id="' + id + '"')) fail('В быстрых настройках отсутствует DOM-якорь: ' + id);
}
if (shade.includes('shade-eyebrow') || shade.includes('qs-brightness-control')) fail('Осталась новая неудачная компоновка быстрых настроек');
if (!shade.includes('<label for="brightness-slider">Интерфейс</label>')) fail('Регулятор должен обозначать яркость именно веб-интерфейса');

const desktopDom = fs.readFileSync(path.join(root, 'src/dom/desktop.html'), 'utf8');
const homeModule = fs.readFileSync(path.join(builtinRoot, 'home.js'), 'utf8');
if (desktopDom.includes('id="widget"')) fail('Рабочий стол не должен быть статичным HTML-виджетом');
if (!homeModule.includes("root.className = 'home-app'")) fail('Рабочий стол должен монтироваться как приложение');

const appearance = fs.readFileSync(path.join(scriptsRoot, 'core/appearance.js'), 'utf8');
if (/Material Theme Builder|Expressive Colors|generatePalette|подражание MD3|приближенн.*MD3/i.test(appearance)) fail('В системе остались ложные заявления о MD3/Expressive color engine');

const html = fs.readFileSync(path.join(root, 'baklava stable.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/i);
if (!script) fail('В standalone отсутствует встроенный скрипт');
else {
  try { new vm.Script(script[1], { filename: 'baklava.standalone.js' }); }
  catch (error) { fail('Синтаксис standalone: ' + error.message); }
}
const requiredIds = ['app', 'boot-screen', 'status-bar', 'desktop', 'taskbar', 'windows-layer', 'qs-panel', 'notif-panel', 'app-drawer', 'open-with-overlay'];
for (const id of requiredIds) if (!html.includes('id="' + id + '"')) fail('В standalone отсутствует DOM-якорь: ' + id);
for (const token of ['settings/pages/network.js', 'settings/pages/connected.js', 'core-battery.js', 'simulateDownload', 'battery_saver']) {
  if (html.includes(token)) fail('В standalone остался демо-код: ' + token);
}
for (const token of ['apps/builtin/core-flashlight.js', 'apps/builtin/core-location.js', 'apps/builtin/downloads.js', 'apps/builtin/screenrecord.js']) {
  if (!html.includes(token)) fail('В standalone отсутствует действующий модуль: ' + token);
}

if (errors.length) process.exit(1);
console.log('\nCHECK OK');
console.log('ES modules checked: ' + jsFiles.length);
console.log('CSS modules checked: ' + cssFiles.length + ' (balanced blocks)');
console.log('Builtin apps checked: ' + builtinApps.length);
console.log('Settings pages checked: ' + settingsPages.length);
console.log('Standalone bundle syntax: OK');
console.log('Fullscreen dragline FLIP and instant manual move/resize: OK');
console.log('Fake network/sound/profile/battery and simulated downloads: absent');
