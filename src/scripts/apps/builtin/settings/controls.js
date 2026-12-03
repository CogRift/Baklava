export function createGroup(parent, title, description = '') {
  const section = document.createElement('section');
  section.className = 'settings-group';
  const heading = document.createElement('h3');
  heading.textContent = title;
  section.appendChild(heading);
  if (description) {
    const hint = document.createElement('p');
    hint.className = 'settings-group-description';
    hint.textContent = description;
    section.appendChild(hint);
  }
  parent.appendChild(section);
  return section;
}

export function createNote(parent, text, tone = 'neutral') {
  const note = document.createElement('div');
  note.className = 'settings-note settings-note-' + tone;
  note.textContent = text;
  parent.appendChild(note);
  return note;
}

export function createToggle(parent, title, description, checked, onChange, options = {}) {
  const row = document.createElement('div');
  row.className = 'settings-row';
  const copy = document.createElement('div');
  copy.className = 'settings-row-copy';
  const label = document.createElement('div');
  label.className = 'settings-row-title';
  label.textContent = title;
  copy.appendChild(label);
  if (description) {
    const hint = document.createElement('div');
    hint.className = 'settings-row-description';
    hint.textContent = description;
    copy.appendChild(hint);
  }
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'settings-switch-input';
  input.checked = Boolean(checked);
  input.disabled = Boolean(options.disabled);
  input.setAttribute('aria-label', title);
  input.addEventListener('change', () => onChange?.(input.checked));
  const visual = document.createElement('span');
  visual.className = 'settings-switch';
  const control = document.createElement('label');
  control.className = 'settings-switch-control';
  control.append(input, visual);
  row.append(copy, control);
  parent.appendChild(row);
  return input;
}

export function createRange(parent, title, description, value, min, max, onChange, suffix = '%') {
  const row = document.createElement('div');
  row.className = 'settings-row settings-row-range';
  const copy = document.createElement('div');
  copy.className = 'settings-row-copy';
  const label = document.createElement('div');
  label.className = 'settings-row-title';
  label.textContent = title;
  const output = document.createElement('output');
  output.className = 'settings-range-value';
  output.textContent = value + suffix;
  copy.append(label, output);
  if (description) {
    const hint = document.createElement('div');
    hint.className = 'settings-row-description';
    hint.textContent = description;
    copy.appendChild(hint);
  }
  const input = document.createElement('input');
  input.type = 'range';
  input.className = 'settings-range';
  input.min = String(min);
  input.max = String(max);
  input.value = String(value);
  input.addEventListener('input', () => {
    output.textContent = input.value + suffix;
    onChange?.(Number(input.value));
  });
  row.append(copy, input);
  parent.appendChild(row);
  return input;
}

export function createSelect(parent, title, description, value, options, onChange) {
  const row = document.createElement('div');
  row.className = 'settings-row';
  const copy = document.createElement('div');
  copy.className = 'settings-row-copy';
  const label = document.createElement('div');
  label.className = 'settings-row-title';
  label.textContent = title;
  copy.appendChild(label);
  if (description) {
    const hint = document.createElement('div');
    hint.className = 'settings-row-description';
    hint.textContent = description;
    copy.appendChild(hint);
  }
  const select = document.createElement('select');
  select.className = 'settings-select';
  options.forEach(option => {
    const element = document.createElement('option');
    element.value = option.value;
    element.textContent = option.label;
    element.selected = option.value === value;
    select.appendChild(element);
  });
  select.addEventListener('change', () => onChange?.(select.value));
  row.append(copy, select);
  parent.appendChild(row);
  return select;
}

export function createAction(parent, title, description, buttonLabel, onClick, options = {}) {
  const row = document.createElement('div');
  row.className = 'settings-row';
  const copy = document.createElement('div');
  copy.className = 'settings-row-copy';
  const label = document.createElement('div');
  label.className = 'settings-row-title';
  label.textContent = title;
  copy.appendChild(label);
  if (description) {
    const hint = document.createElement('div');
    hint.className = 'settings-row-description';
    hint.textContent = description;
    copy.appendChild(hint);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = options.danger ? 'button button-danger' : 'button button-secondary';
  button.textContent = buttonLabel;
  button.disabled = Boolean(options.disabled);
  button.addEventListener('click', onClick);
  row.append(copy, button);
  parent.appendChild(row);
  return button;
}

export function createValue(parent, title, value, description = '') {
  const row = document.createElement('div');
  row.className = 'settings-row settings-row-value';
  const copy = document.createElement('div');
  copy.className = 'settings-row-copy';
  const label = document.createElement('div');
  label.className = 'settings-row-title';
  label.textContent = title;
  const valueElement = document.createElement('div');
  valueElement.className = 'settings-value';
  valueElement.textContent = value;
  copy.append(label, valueElement);
  if (description) {
    const hint = document.createElement('div');
    hint.className = 'settings-row-description';
    hint.textContent = description;
    copy.appendChild(hint);
  }
  row.appendChild(copy);
  parent.appendChild(row);
  return valueElement;
}

export function createTextInput(parent, title, description, value, placeholder, onChange) {
  const row = document.createElement('div');
  row.className = 'settings-row';
  const copy = document.createElement('div');
  copy.className = 'settings-row-copy';
  const label = document.createElement('div');
  label.className = 'settings-row-title';
  label.textContent = title;
  copy.appendChild(label);
  if (description) {
    const hint = document.createElement('div');
    hint.className = 'settings-row-description';
    hint.textContent = description;
    copy.appendChild(hint);
  }
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'settings-text-input';
  input.value = value || '';
  input.placeholder = placeholder || '';
  input.addEventListener('change', () => onChange?.(input.value));
  row.append(copy, input);
  parent.appendChild(row);
  return input;
}

export function persistPreferences(ctx) {
  try {
    localStorage.setItem('baklava-system-preferences', JSON.stringify(ctx.state.systemPreferences));
  } catch (error) {
    console.warn('[Baklava:settings] Не удалось сохранить предпочтения', error);
  }
}

export function persistValue(key, value) {
  try { localStorage.setItem(key, String(value)); }
  catch (error) { console.warn('[Baklava:settings] Не удалось сохранить ' + key, error); }
}

export function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return (value / Math.pow(1024, exponent)).toFixed(exponent ? 1 : 0) + ' ' + units[exponent];
}
