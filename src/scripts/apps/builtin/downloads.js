export function createDownloadsApp() {
  return {
    id: 'downloads',
    name: 'Загрузки',
    icon: 'download',
    preferredSize: { width: 760, height: 560 },
    createWindow: intent => {
      const root = document.createElement('main');
      root.className = 'downloads-app';

      const form = document.createElement('form');
      form.className = 'downloads-add-panel';
      const input = document.createElement('input');
      input.type = 'url';
      input.name = 'url';
      input.required = true;
      input.autocomplete = 'url';
      input.placeholder = 'Ссылка на файл';
      input.setAttribute('aria-label', 'Ссылка на файл');
      const add = document.createElement('button');
      add.type = 'submit';
      add.className = 'button button-primary';
      add.textContent = 'Добавить ссылку';
      form.append(input, add);

      const note = document.createElement('p');
      note.className = 'downloads-browser-note';
      note.textContent = 'Фактическое скачивание выполняет браузер. Здесь хранятся ссылки; прогресс и история загрузок доступны в браузере.';

      const list = document.createElement('section');
      list.className = 'downloads-list';
      list.setAttribute('aria-live', 'polite');

      root.append(form, note, list);

      const storageKey = 'downloads_list';
      let items = [];
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
        if (Array.isArray(saved)) items = saved.filter(item => item && typeof item.url === 'string');
      } catch {
        items = [];
      }

      const save = () => {
        try {
          localStorage.setItem(storageKey, JSON.stringify(items));
        } catch (error) {
          console.warn('[Baklava:downloads] Не удалось сохранить список ссылок', error);
        }
      };

      const filenameFromUrl = url => {
        try {
          const pathname = new URL(url).pathname;
          const part = pathname.split('/').filter(Boolean).pop();
          return part ? decodeURIComponent(part) : 'Файл без имени';
        } catch {
          return 'Файл без имени';
        }
      };

      const addUrl = raw => {
        let parsed;
        try {
          parsed = new URL(raw);
        } catch {
          note.textContent = 'Проверь ссылку: нужен полный адрес http:// или https://.';
          return;
        }
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          note.textContent = 'Поддерживаются только ссылки HTTP и HTTPS.';
          return;
        }
        if (items.some(item => item.url === parsed.href)) {
          note.textContent = 'Эта ссылка уже есть в списке.';
          return;
        }
        items.unshift({
          id: 'download-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          url: parsed.href,
          filename: filenameFromUrl(parsed.href),
          created: Date.now()
        });
        save();
        render();
        note.textContent = 'Ссылка добавлена. Нажми «Скачать», чтобы передать её браузеру.';
      };

      const makeButton = (label, className, action) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.textContent = label;
        button.addEventListener('click', action);
        return button;
      };

      const render = () => {
        list.replaceChildren();
        if (!items.length) {
          const empty = document.createElement('div');
          empty.className = 'downloads-empty';
          empty.textContent = 'Список пока пуст';
          list.appendChild(empty);
          return;
        }

        items.forEach(item => {
          const row = document.createElement('article');
          row.className = 'download-item';

          const info = document.createElement('div');
          info.className = 'download-file-heading';
          const glyph = document.createElement('span');
          glyph.className = 'material-icons';
          glyph.textContent = 'insert_drive_file';
          const copy = document.createElement('div');
          copy.className = 'download-file-copy';
          const filename = document.createElement('strong');
          filename.className = 'download-filename';
          filename.textContent = item.filename || filenameFromUrl(item.url);
          const url = document.createElement('span');
          url.className = 'download-url';
          url.textContent = item.url;
          copy.append(filename, url);
          info.append(glyph, copy);

          const status = document.createElement('span');
          status.className = 'download-status';
          status.textContent = 'Ссылка сохранена';

          const controls = document.createElement('div');
          controls.className = 'download-controls';
          const download = makeButton('Скачать', 'button button-primary', () => {
            const link = document.createElement('a');
            link.href = item.url;
            link.download = item.filename || filenameFromUrl(item.url);
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.hidden = true;
            document.body.appendChild(link);
            link.click();
            link.remove();
            status.textContent = 'Ссылка передана браузеру';
          });
          const open = makeButton('Открыть', 'button button-secondary', () => {
            window.open(item.url, '_blank', 'noopener,noreferrer');
          });
          const remove = makeButton('Удалить', 'button button-secondary', () => {
            items = items.filter(candidate => candidate.id !== item.id);
            save();
            render();
          });
          controls.append(download, open, remove);
          row.append(info, status, controls);
          list.appendChild(row);
        });
      };

      form.addEventListener('submit', event => {
        event.preventDefault();
        const value = input.value.trim();
        if (!value) return;
        addUrl(value);
        input.value = '';
      });

      if (intent?.action === 'download' && intent.url) addUrl(intent.url);
      render();
      return root;
    }
  };
}
