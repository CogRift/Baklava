const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const scriptsRoot = path.join(root, 'src/scripts');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const cssFiles = [
  'foundation.css',
  'desktop.css',
  'panels.css',
  'system-ui.css',
  'tiles.css',
  'popups.css',
  'interactions.css',
  'components.css',
  'settings.css',
  'responsive.css',
  'capture.css',
  'accent.css'
];

const domFiles = [
  'app-shell-start.html',
  'boot-screen.html',
  'status-bar.html',
  'desktop.html',
  'taskbar.html',
  'window-layer.html',
  'shade.html',
  'app-launcher.html',
  'system-overlays.html',
  'app-shell-end.html'
];

function walk(dir, base) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full, base));
    else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(path.relative(base, full).split(path.sep).join('/'));
    }
  }
  return files.sort();
}

function resolveModule(fromId, specifier) {
  if (!specifier.startsWith('.')) throw new Error('В standalone недоступен внешний модуль: ' + specifier);
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromId), specifier));
  if (resolved.startsWith('../') || resolved === '..') throw new Error('Выход за пределы src/scripts: ' + specifier);
  return resolved;
}

function transpileModule(id, source) {
  const exported = new Set();

  source = source.replace(
    /^\s*import\s+\{([\s\S]*?)\}\s+from\s+(['"])([^'"]+)\2\s*;?\s*$/gm,
    function(_, members, quote, specifier) {
      const resolved = resolveModule(id, specifier);
      const destructuring = members.split(',').map(part => part.trim()).filter(Boolean).map(part => {
        const match = part.match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/);
        if (!match) throw new Error('Неподдерживаемый named import в ' + id + ': ' + part);
        return match[2] ? match[1] + ': ' + match[2] : match[1];
      }).join(', ');
      return 'const { ' + destructuring + ' } = __require(' + JSON.stringify(resolved) + ');';
    }
  );

  source = source.replace(
    /^\s*import\s+(['"])([^'"]+)\1\s*;?\s*$/gm,
    function(_, quote, specifier) {
      return '__require(' + JSON.stringify(resolveModule(id, specifier)) + ');';
    }
  );

  source = source.replace(/\bimport\s*\(/g, '__dynamicImportFrom(' + JSON.stringify(id) + ', ');

  source = source.replace(
    /^(\s*)export\s+(async\s+)?function\s+([\w$]+)/gm,
    function(_, indent, asyncKeyword, name) {
      exported.add(name);
      return indent + (asyncKeyword || '') + 'function ' + name;
    }
  );

  source = source.replace(
    /^(\s*)export\s+(const|let|var|class)\s+([\w$]+)/gm,
    function(_, indent, kind, name) {
      exported.add(name);
      return indent + kind + ' ' + name;
    }
  );

  source = source.replace(
    /^(\s*)export\s*\{([^}]+)\}\s*;?\s*$/gm,
    function(_, indent, members) {
      const assignments = members.split(',').map(part => {
        const match = part.trim().match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/);
        if (!match) throw new Error('Неподдерживаемый export list в ' + id + ': ' + part);
        exported.add(match[1]);
        return (match[2] || match[1]) + ': ' + match[1];
      });
      return indent + 'Object.assign(module.exports, { ' + assignments.join(', ') + ' });';
    }
  );

  if (exported.size) {
    source += '\nObject.assign(module.exports, { ' +
      Array.from(exported).map(name => name + ': ' + name).join(', ') +
      ' });\n';
  }
  return source;
}

const moduleIds = walk(scriptsRoot, scriptsRoot);
if (!moduleIds.includes('main.js')) throw new Error('Не найден src/scripts/main.js');

const factories = moduleIds.map(id => {
  const source = transpileModule(id, read('src/scripts/' + id));
  return JSON.stringify(id) + ': function(module, exports, __require, __dynamicImportFrom) {\n' +
    source + '\n}';
});

const bundledScript = '(function() {\n' +
  '  "use strict";\n' +
  '  const __factories = {\n' + factories.join(',\n') + '\n  };\n' +
  '  const __cache = Object.create(null);\n' +
  '  function __require(id) {\n' +
  '    if (__cache[id]) return __cache[id].exports;\n' +
  '    const factory = __factories[id];\n' +
  '    if (!factory) throw new Error("Модуль отсутствует в автономной сборке: " + id);\n' +
  '    const module = { id: id, exports: {} };\n' +
  '    __cache[id] = module;\n' +
  '    try { factory(module, module.exports, __require, __dynamicImportFrom); }\n' +
  '    catch (error) { delete __cache[id]; throw error; }\n' +
  '    return module.exports;\n' +
  '  }\n' +
  '  function __dynamicImportFrom(fromId, specifier) {\n' +
  '    if (typeof specifier !== "string") return Promise.reject(new Error("Динамический import должен использовать строковый путь"));\n' +
  '    let id;\n' +
  '    try { id = resolve(fromId, specifier); } catch (error) { return Promise.reject(error); }\n' +
  '    return Promise.resolve().then(function() { return __require(id); });\n' +
  '  }\n' +
  '  function resolve(fromId, specifier) {\n' +
  '    if (!specifier.startsWith(".")) throw new Error("Внешний модуль недоступен: " + specifier);\n' +
  '    const parts = fromId.split("/").slice(0, -1).concat(specifier.split("/"));\n' +
  '    const stack = [];\n' +
  '    for (const part of parts) {\n' +
  '      if (part === "." || part === "") continue;\n' +
  '      if (part === "..") stack.pop(); else stack.push(part);\n' +
  '    }\n' +
  '    const id = stack.join("/");\n' +
  '    if (!__factories[id]) throw new Error("Модуль отсутствует в автономной сборке: " + id);\n' +
  '    return id;\n' +
  '  }\n' +
  '  __require("main.js");\n' +
  '})();';

new vm.Script(bundledScript, { filename: 'baklava.standalone.bundle.js' });

const css = cssFiles.map(file => read('src/styles/' + file)).join('\n');
const dom = domFiles.map(file => read('src/dom/' + file)).join('\n');

const commonHead = [
  '<!DOCTYPE html>', '<html lang="ru">', '<head>',
  '  <meta charset="UTF-8">',
  '  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">',
  '  <title>Baklava</title>',
  '  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 64 64%27%3E%3Crect width=%2764%27 height=%2764%27 rx=%2718%27 fill=%27%236750A4%27/%3E%3Cpath d=%27M18 45V19h8v10l10-10h11L32 32l16 13H36L26 35v10z%27 fill=%27white%27/%3E%3C/svg%3E">',
  '  <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">',
  '  <link href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet">'
];

const standaloneHead = [
  ...commonHead, '  <style>', '\n' + css + '\n', '  </style>', '</head>', '<body>'
].join('\n');

const html = standaloneHead + '\n' + dom + '\n<script>\n' +
  bundledScript.replace(/<\/script/gi, '<\\/script>') +
  '\n</script>\n</body>\n</html>\n';

const devHead = [
  ...commonHead,
  ...cssFiles.map(file => '  <link rel="stylesheet" href="./src/styles/' + file + '">'),
  '</head>', '<body>'
].join('\n');

const devHtml = devHead + '\n' + dom +
  '\n  <script type="module" src="./src/scripts/main.js"></script>\n</body>\n</html>\n';

new vm.Script(bundledScript, { filename: 'baklava.bundle.js' });
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'index.html'), devHtml);
fs.writeFileSync(path.join(root, 'dist/baklava stable.html'), html);
fs.writeFileSync(path.join(root, 'baklava stable.html'), html);

console.log('Built standalone HTML: ' + path.join(root, 'baklava stable.html'));
console.log('Built dist copy: ' + path.join(root, 'dist/baklava stable.html'));
console.log('ES modules: ' + moduleIds.length + '; CSS: ' + cssFiles.length + '; DOM fragments: ' + domFiles.length);
console.log('Bundle: ' + Buffer.byteLength(bundledScript) + ' bytes; CSS: ' +
  Buffer.byteLength(css) + ' bytes; DOM: ' + Buffer.byteLength(dom) + ' bytes.');
