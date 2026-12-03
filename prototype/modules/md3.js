import { createWasmPalette } from "./theme-wasm.js";

const TOKEN_PALETTE_INDEX = Object.freeze({
  "md.sys.color.primary": 0,
  "md.sys.color.primaryContainer": 1,
  "md.sys.color.onPrimary": 7,
  "md.sys.color.onPrimaryContainer": 6,
  "md.sys.color.secondary": 2,
  "md.sys.color.tertiary": 3,
  "md.sys.color.surface": 4,
  "md.sys.color.surfaceContainer": 5,
  "md.sys.color.onSurface": 6,
  "md.sys.color.outline": 7,
  "md.sys.color.outlineVariant": 7,
  "md.sys.color.onSurfaceVariant": 6,
  "md.sys.color.surfaceContainerHigh": 5,
  "md.sys.color.error": 3,
  "md.sys.color.onError": 7
});
const CSS_TOKEN_NAMES = Object.freeze({
  "--md-sys-color-primary": "md.sys.color.primary",
  "--md-sys-color-primary-container": "md.sys.color.primaryContainer",
  "--md-sys-color-on-primary": "md.sys.color.onPrimary",
  "--md-sys-color-on-primary-container": "md.sys.color.onPrimaryContainer",
  "--md-sys-color-secondary": "md.sys.color.secondary",
  "--md-sys-color-tertiary": "md.sys.color.tertiary",
  "--md-sys-color-surface": "md.sys.color.surface",
  "--md-sys-color-surface-container": "md.sys.color.surfaceContainer",
  "--md-sys-color-on-surface": "md.sys.color.onSurface",
  "--md-sys-color-outline": "md.sys.color.outline",
  "--md-sys-color-outline-variant": "md.sys.color.outlineVariant",
  "--md-sys-color-on-surface-variant": "md.sys.color.onSurfaceVariant",
  "--md-sys-color-surface-container-high": "md.sys.color.surfaceContainerHigh"
});

function parseSeed(value) {
  const match = String(value).trim().match(/^#?([a-f0-9]{6})$/i);
  if (!match) throw new TypeError("Seed color must be a 6-digit hex value");
  return Number.parseInt(match[1], 16) >>> 0;
}

function applyTokenMetadata(tree, palette) {
  const tokenMap = Object.fromEntries(Object.entries(TOKEN_PALETTE_INDEX).map(([token, index]) => [token, palette[index]]));
  const clone = {
    kind: tree.kind,
    component: tree.component,
    props: { ...tree.props, resolvedColorTokens: tokenMap },
    children: (tree.children || []).map(child => applyTokenMetadata(child, palette))
  };
  return clone;
}

/**
 * @experimental
 * The MD3 design handler turns semantic token references into CSS custom properties with WASM palette output.
 * Example: await createMd3Handler().process(createDesignShowcase("#6750a4")).
 */
export function createMd3Handler({ seed = "#6750a4" } = {}) {
  let currentSeed = seed;
  let paletteEnginePromise = null;

  async function getPalette() {
    paletteEnginePromise ||= createWasmPalette();
    const engine = await paletteEnginePromise;
    return engine.generate(parseSeed(currentSeed));
  }

  return {
    id: "com.system.md3",
    role: "mutator",
    branch: "theme",
    stateless: true,
    setSeed(value) {
      parseSeed(value);
      currentSeed = value;
      return currentSeed;
    },
    // Map semantic tokens to generated theme values and return a styled VDOM descriptor.
    async process(tree) {
      const palette = await getPalette();
      const tokenMap = Object.fromEntries(Object.entries(TOKEN_PALETTE_INDEX).map(([token, index]) => [token, palette[index]]));
      const theme = Object.fromEntries(Object.entries(CSS_TOKEN_NAMES).map(([name, token]) => [name, tokenMap[token]]));
      return {
        plugin: "com.system.md3",
        raw: false,
        tree: applyTokenMetadata(tree, palette),
        theme,
        tokenMap
      };
    }
  };
}
