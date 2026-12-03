export function createAccentApp(ctx) {
  return {
    id: 'accent',
    name: 'Акцентный цвет',
    icon: 'palette',
    preferredSize: { width: 540, height: 500 },
    createWindow: () => {
      const root = document.createElement('main');
      root.className = 'accent-app';

      const header = document.createElement('header');
      header.className = 'accent-header';
      const copy = document.createElement('div');
      const heading = document.createElement('h2');
      heading.textContent = 'Акцентный цвет';
      const description = document.createElement('p');
      description.textContent = 'Цвет кнопок, выделения и активных элементов';
      copy.append(heading, description);

      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'button button-secondary';
      reset.textContent = 'Сбросить';
      header.append(copy, reset);

      const selected = document.createElement('section');
      selected.className = 'accent-selected';
      const swatch = document.createElement('span');
      swatch.className = 'accent-selected-swatch';
      swatch.setAttribute('aria-hidden', 'true');
      const meta = document.createElement('div');
      meta.className = 'accent-selected-meta';
      const label = document.createElement('span');
      label.textContent = 'Выбранный цвет';
      const hex = document.createElement('strong');
      hex.id = 'accent-current-hex';
      meta.append(label, hex);
      selected.append(swatch, meta);

      const palette = document.createElement('section');
      palette.className = 'accent-palette';
      const paletteTitle = document.createElement('h3');
      paletteTitle.textContent = 'Цвета';
      const swatches = document.createElement('div');
      swatches.className = 'accent-swatches';
      swatches.id = 'accent-swatches';

      const colors = [
        '#6750A4', '#536DFE', '#2962FF', '#00897B',
        '#2E7D32', '#7CB342', '#D97706', '#E64A19',
        '#C62828', '#AD1457', '#8E24AA', '#546E7A'
      ];

      colors.forEach(color => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'accent-swatch';
        button.dataset.color = color;
        button.style.backgroundColor = color;
        button.setAttribute('aria-label', 'Выбрать цвет ' + color);
        button.title = color;
        swatches.appendChild(button);
      });
      palette.append(paletteTitle, swatches);

      const custom = document.createElement('section');
      custom.className = 'accent-custom';
      const customCopy = document.createElement('div');
      const customTitle = document.createElement('strong');
      customTitle.textContent = 'Свой цвет';
      const customHint = document.createElement('span');
      customHint.textContent = 'Выбери оттенок вручную';
      customCopy.append(customTitle, customHint);

      const picker = document.createElement('input');
      picker.id = 'accent-picker';
      picker.type = 'color';
      picker.value = ctx.state.accentColor || '#6750A4';
      picker.setAttribute('aria-label', 'Свой акцентный цвет');
      custom.append(customCopy, picker);

      root.append(header, selected, palette, custom);

      const apply = value => {
        const color = String(value).toUpperCase();
        ctx.applyAccentColor(color);
        hex.textContent = color;
        swatch.style.backgroundColor = color;
        picker.value = color;
        swatches.querySelectorAll('.accent-swatch').forEach(button => {
          const active = button.dataset.color.toLowerCase() === color.toLowerCase();
          button.classList.toggle('selected', active);
          button.setAttribute('aria-pressed', String(active));
        });
      };

      swatches.addEventListener('click', event => {
        const button = event.target.closest('.accent-swatch');
        if (button) apply(button.dataset.color);
      });
      picker.addEventListener('input', event => apply(event.target.value));
      reset.addEventListener('click', () => apply('#6750A4'));
      apply(ctx.state.accentColor || '#6750A4');
      return root;
    }
  };
}
