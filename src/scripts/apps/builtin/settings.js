import { settingsCategories, loadSettingsPage } from './settings/catalog.js';

export function createSettingsApp(ctx) {
  return {
    id: 'settings',
    name: 'Настройки',
    icon: 'settings',
    preferredSize: { width: 1040, height: 720 },
    createWindow: () => createSettingsWindow(ctx)
  };
}

function createSettingsWindow(ctx) {
  const root = document.createElement('main');
  root.className = 'settings-app';
  root.setAttribute('aria-label', 'Настройки Baklava');

  const top = document.createElement('header');
  top.className = 'settings-topbar';

  const brand = document.createElement('div');
  brand.className = 'settings-brand';
  const brandIcon = document.createElement('span');
  brandIcon.className = 'material-icons';
  brandIcon.textContent = 'tune';
  const brandName = document.createElement('span');
  brandName.textContent = 'Настройки';
  brand.append(brandIcon, brandName);

  const search = document.createElement('label');
  search.className = 'settings-search';
  const searchIcon = document.createElement('span');
  searchIcon.className = 'material-icons';
  searchIcon.textContent = 'search';
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = 'Найти настройку';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Поиск по настройкам');
  search.append(searchIcon, input);

  const mobileToggle = document.createElement('button');
  mobileToggle.type = 'button';
  mobileToggle.className = 'settings-mobile-nav-toggle';
  mobileToggle.setAttribute('aria-label', 'Открыть разделы настроек');
  mobileToggle.setAttribute('aria-expanded', 'false');
  mobileToggle.innerHTML = '<span class="material-icons">menu</span>';

  const collapseButton = document.createElement('button');
  collapseButton.type = 'button';
  collapseButton.className = 'settings-collapse-button';
  collapseButton.setAttribute('aria-label', 'Свернуть боковую панель');
  collapseButton.innerHTML = '<span class="material-icons">left_panel_close</span>';
  top.append(brand, search, collapseButton, mobileToggle);

  const layout = document.createElement('div');
  layout.className = 'settings-layout';

  const sidebar = document.createElement('nav');
  sidebar.className = 'settings-sidebar';
  sidebar.setAttribute('aria-label', 'Категории настроек');

  const sidebarHeader = document.createElement('div');
  sidebarHeader.className = 'settings-sidebar-heading';
  sidebarHeader.textContent = 'Все разделы';
  sidebar.appendChild(sidebarHeader);

  const navList = document.createElement('div');
  navList.className = 'settings-nav-list';
  sidebar.appendChild(navList);

  const main = document.createElement('section');
  main.className = 'settings-main';
  main.setAttribute('aria-live', 'polite');

  const pageHeader = document.createElement('header');
  pageHeader.className = 'settings-page-header';
  const breadcrumb = document.createElement('div');
  breadcrumb.className = 'settings-breadcrumb';
  breadcrumb.textContent = 'Baklava  /  Настройки';
  const title = document.createElement('h1');
  const subtitle = document.createElement('p');
  pageHeader.append(breadcrumb, title, subtitle);

  const pageContent = document.createElement('div');
  pageContent.className = 'settings-page-content';
  main.append(pageHeader, pageContent);

  layout.append(sidebar, main);
  root.append(top, layout);

  const savedCategory = (() => { try { return localStorage.getItem('baklava-settings-category'); } catch { return null; } })();
  let activeCategory = settingsCategories.some(category => category.id === savedCategory) ? savedCategory : 'display';
  let loadToken = 0;
  let filter = '';
  const closeMobileNavigation = () => {
    root.classList.remove('settings-nav-open');
    mobileToggle.setAttribute('aria-expanded', 'false');
  };

  const renderNavigation = () => {
    navList.replaceChildren();
    const query = filter.trim().toLocaleLowerCase('ru');
    const filtered = settingsCategories.filter(category => {
      if (!query) return true;
      return (category.label + ' ' + category.group + ' ' + category.keywords).toLocaleLowerCase('ru').includes(query);
    });

    const groups = new Map();
    filtered.forEach(category => {
      if (!groups.has(category.group)) groups.set(category.group, []);
      groups.get(category.group).push(category);
    });

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'settings-search-empty';
      empty.textContent = 'Разделы не найдены';
      navList.appendChild(empty);
      return;
    }

    groups.forEach((items, groupName) => {
      const group = document.createElement('div');
      group.className = 'settings-nav-group';
      const heading = document.createElement('div');
      heading.className = 'settings-nav-group-title';
      heading.textContent = groupName;
      group.appendChild(heading);

      items.forEach(category => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'settings-nav-item';
        button.classList.toggle('active', category.id === activeCategory);
        button.setAttribute('aria-current', category.id === activeCategory ? 'page' : 'false');
        button.dataset.category = category.id;

        const icon = document.createElement('span');
        icon.className = 'material-icons';
        icon.textContent = category.icon;
        const label = document.createElement('span');
        label.textContent = category.label;

        button.append(icon, label);
        button.addEventListener('click', () => {
          renderCategory(category.id);
          closeMobileNavigation();
        });
        group.appendChild(button);
      });

      navList.appendChild(group);
    });
  };

  const renderError = (category, error) => {
    pageContent.replaceChildren();
    const panel = document.createElement('section');
    panel.className = 'settings-load-error';
    const icon = document.createElement('span');
    icon.className = 'material-icons';
    icon.textContent = 'extension_off';
    const heading = document.createElement('h2');
    heading.textContent = 'Раздел временно недоступен';
    const message = document.createElement('p');
    message.textContent = error?.message || 'Не удалось загрузить модуль этого раздела';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'button button-primary';
    retry.textContent = 'Повторить';
    retry.addEventListener('click', () => renderCategory(category.id));
    panel.append(icon, heading, message, retry);
    pageContent.appendChild(panel);
  };

  const renderCategory = async id => {
    const category = settingsCategories.find(item => item.id === id);
    if (!category) return;

    activeCategory = id;
    renderNavigation();
    title.textContent = category.label;
    breadcrumb.textContent = 'Baklava  /  Настройки  /  ' + category.label;
    subtitle.textContent = category.description || 'Параметры интерфейса Baklava';
    try { localStorage.setItem('baklava-settings-category', id); } catch {}
    sidebar.classList.remove('settings-sidebar-open');

    const token = ++loadToken;
    pageContent.innerHTML = '<div class="settings-page-loading"><span class="material-icons">progress_activity</span><span>Загрузка раздела…</span></div>';

    try {
      const module = await loadSettingsPage(id);
      if (token !== loadToken) return;
      if (typeof module.renderPage !== 'function') throw new Error('В модуле раздела нет renderPage()');
      pageContent.replaceChildren();
      const content = document.createElement('div');
      content.className = 'settings-page-groups';
      module.renderPage(ctx, content);
      pageContent.appendChild(content);
      applyRowFilter();
    } catch (error) {
      if (token !== loadToken) return;
      console.error('[Baklava:settings] Не удалось открыть раздел ' + id, error);
      ctx.recordAppFailure?.('settings:' + id, error);
      renderError(category, error);
    }
  };

  const applyRowFilter = () => {
    const query = filter.trim().toLocaleLowerCase('ru');
    pageContent.querySelectorAll('.settings-row').forEach(row => {
      row.hidden = Boolean(query) && !row.textContent.toLocaleLowerCase('ru').includes(query);
    });
    pageContent.querySelectorAll('.settings-group').forEach(group => {
      const visibleRows = [...group.querySelectorAll('.settings-row')].some(row => !row.hidden);
      const hasNote = group.querySelector('.settings-note');
      group.hidden = Boolean(query) && !visibleRows && !hasNote && !group.textContent.toLocaleLowerCase('ru').includes(query);
    });
  };

  input.addEventListener('input', () => {
    filter = input.value;
    renderNavigation();
    applyRowFilter();
    if (filter.trim() && !settingsCategories.some(category => category.id === activeCategory && (category.label + ' ' + category.keywords).toLocaleLowerCase('ru').includes(filter.toLocaleLowerCase('ru')))) {
      const firstMatch = settingsCategories.find(category => (category.label + ' ' + category.keywords).toLocaleLowerCase('ru').includes(filter.toLocaleLowerCase('ru')));
      if (firstMatch && !pageContent.querySelector('.settings-row:not([hidden])')) renderCategory(firstMatch.id);
    }
  });

  main.addEventListener('click', closeMobileNavigation);
  layout.addEventListener('click', event => {
    if (event.target === layout && root.classList.contains('settings-nav-open')) closeMobileNavigation();
  });

  collapseButton.addEventListener('click', () => {
    const collapsed = !root.classList.contains('settings-sidebar-collapsed');
    root.classList.toggle('settings-sidebar-collapsed', collapsed);
    collapseButton.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    collapseButton.setAttribute('aria-label', collapsed ? 'Развернуть боковую панель' : 'Свернуть боковую панель');
    collapseButton.querySelector('.material-icons').textContent = collapsed ? 'left_panel_open' : 'left_panel_close';
    try { localStorage.setItem('baklava-settings-sidebar-collapsed', String(collapsed)); } catch {}
  });

  try {
    const collapsed = localStorage.getItem('baklava-settings-sidebar-collapsed') === 'true';
    root.classList.toggle('settings-sidebar-collapsed', collapsed);
    collapseButton.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    collapseButton.setAttribute('aria-label', collapsed ? 'Развернуть боковую панель' : 'Свернуть боковую панель');
    collapseButton.querySelector('.material-icons').textContent = collapsed ? 'left_panel_open' : 'left_panel_close';
  } catch {}

  mobileToggle.addEventListener('click', () => {
    const open = !root.classList.contains('settings-nav-open');
    root.classList.toggle('settings-nav-open', open);
    mobileToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  root.addEventListener('settings-refresh', () => renderCategory(activeCategory));
  root.addEventListener('settings-storage-refresh', () => renderCategory(activeCategory));

  renderCategory(activeCategory);
  return root;
}
