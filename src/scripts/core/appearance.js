function normalizeHex(value) {
  const raw = String(value || '').trim().replace(/^#/, '');
  const expanded = raw.length === 3 ? raw.split('').map(char => char + char).join('') : raw;
  if (!/^[\da-f]{6}$/i.test(expanded)) return '#6750A4';
  return '#' + expanded.toUpperCase();
}

function linearChannel(value) {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(color) {
  const hex = normalizeHex(color).slice(1);
  const r = linearChannel(parseInt(hex.slice(0, 2), 16));
  const g = linearChannel(parseInt(hex.slice(2, 4), 16));
  const b = linearChannel(parseInt(hex.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function readableText(background) {
  const luminance = relativeLuminance(background);
  const whiteContrast = 1.05 / (luminance + 0.05);
  const darkContrast = (luminance + 0.05) / 0.05;
  return whiteContrast >= darkContrast ? '#FFFFFF' : '#17151B';
}

export function registerAppearance(ctx) {
  ctx.applyAccentColor = function applyAccentColor(input) {
    const color = normalizeHex(input);
    ctx.state.accentColor = color;

    try {
      localStorage.setItem('accent', color);
    } catch (error) {
      console.warn('[Baklava] Не удалось сохранить акцентный цвет', error);
    }

    const targets = [document.documentElement, document.body];
    const values = {
      '--md-sys-color-primary': color,
      '--md-sys-color-on-primary': readableText(color),
      '--md-sys-color-primary-container': 'color-mix(in srgb, ' + color + ' 18%, var(--md-sys-color-surface))',
      '--md-sys-color-on-primary-container': 'var(--md-sys-color-on-surface)',
      '--md-sys-color-surface-tint': color,
      '--md-sys-color-inverse-primary': color
    };

    for (const target of targets) {
      for (const [name, value] of Object.entries(values)) {
        target.style.setProperty(name, value);
      }
    }
  };

  ctx.applyWallpaper = function applyWallpaper() {
    const isDark = ctx.body.classList.contains('dark-theme');
    const baseWall = ctx.state.wallpaper;

    if (baseWall && baseWall.startsWith('live:')) {
      const providerId = baseWall.split(':')[1];
      const provider = window.liveWallpaperProviders?.get(providerId);
      if (provider) {
        const background = provider.getBackground?.();
        const dynamicColor = provider.getColor?.();
        if (background) ctx.desktop.style.background = background;
        if (dynamicColor) ctx.applyAccentColor(dynamicColor);
        return;
      }
    }

    if (baseWall === 'grad1') {
      ctx.desktop.style.background = isDark
        ? 'linear-gradient(145deg, #2b2533 0%, #1f1a24 100%)'
        : 'linear-gradient(145deg, #f5ebff 0%, #eaddff 100%)';
    } else if (baseWall === 'grad2') {
      ctx.desktop.style.background = isDark
        ? 'linear-gradient(135deg, #1a2a3a, #0f1a24)'
        : 'linear-gradient(135deg, #a8d8ea, #e0f2fe)';
    } else {
      ctx.desktop.style.background = baseWall || '';
    }
  };
}

export function initializeAppearance(ctx) {
  if (ctx.state.theme === 'dark') ctx.body.classList.add('dark-theme');
  ctx.applyAccentColor(ctx.state.accentColor);
}
