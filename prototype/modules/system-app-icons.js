const SVG_NS = "http://www.w3.org/2000/svg";

const ICONS = Object.freeze({
  "com.system.app-manager": Object.freeze({
    glyph: "▤",
    accent: "#496D9C",
    paths: ["M10 8H38V39H10Z", "M16 15H32", "M16 22H32", "M16 29H27"]
  }),
  "com.system.cache": Object.freeze({
    glyph: "⌁",
    accent: "#8A7046",
    paths: ["M9 16C14 7 20 7 24 16S34 25 39 16", "M9 32C14 23 20 23 24 32S34 41 39 32"]
  }),
  "com.system.defaults": Object.freeze({
    glyph: "✓",
    accent: "#527A67",
    paths: ["M8 11H40V39H8Z", "M15 19L20 24L29 15", "M15 31H33"]
  }),
  "com.system.desktop.grid": Object.freeze({
    glyph: "▦",
    accent: "#586DAB",
    paths: ["M8 8H20V20H8Z", "M28 8H40V20H28Z", "M8 28H20V40H8Z", "M28 28H40V40H28Z"]
  }),
  "com.system.desktop.compact": Object.freeze({
    glyph: "☷",
    accent: "#6B6D9E",
    paths: ["M8 10H40", "M8 18H40", "M8 26H40", "M8 34H40", "M8 42H30"]
  }),
  "com.system.design": Object.freeze({
    glyph: "✦",
    accent: "#7057A1",
    paths: ["M24 5L28 19L42 24L28 29L24 43L20 29L6 24L20 19Z"]
  }),
  "com.system.localization": Object.freeze({
    glyph: "文",
    accent: "#557B65",
    paths: ["M8 12H40", "M24 8V13", "M13 18H35", "M17 18C18 27 30 34 39 36", "M31 18C29 27 19 34 9 37"]
  }),
  "com.system.network": Object.freeze({
    glyph: "⌁",
    accent: "#347C83",
    paths: ["M7 17C17 7 31 7 41 17", "M13 24C20 17 28 17 35 24", "M20 31C23 28 25 28 28 31"],
    circles: [[24, 38, 2]]
  }),
  "com.system.window-manager": Object.freeze({
    glyph: "▱",
    accent: "#96694C",
    paths: ["M7 9H41V39H7Z", "M7 17H41", "M15 17V39", "M22 25H35", "M22 32H35"]
  }),
  "com.system.dynarouter.ui": Object.freeze({
    glyph: "⋈",
    accent: "#5968C9",
    paths: ["M12 13L24 33L36 13", "M12 13H36"],
    circles: [[12, 13, 4], [36, 13, 4], [24, 34, 4]]
  }),
  "com.system.installer": Object.freeze({
    glyph: "↓",
    accent: "#287C86",
    paths: [
      "M9 12L24 5L39 12L24 20Z",
      "M9 12V34L24 43L39 34V12",
      "M24 20V43",
      "M24 25V35",
      "M18 29L24 35L30 29"
    ]
  }),
  "com.system.permissions": Object.freeze({
    glyph: "✓",
    accent: "#397C63",
    paths: [
      "M24 5L38 11V21C38 31 32 38 24 43C16 38 10 31 10 21V11Z",
      "M17 24L22 29L32 18"
    ]
  }),
  "com.system.process-monitor": Object.freeze({
    glyph: "▥",
    accent: "#4D70A8",
    paths: [
      "M9 9V39H40",
      "M15 32V25H21V32Z",
      "M25 32V18H31V32Z",
      "M35 32V12H40V32Z"
    ]
  }),
  "com.system.root-console": Object.freeze({
    glyph: ">_",
    accent: "#6654A5",
    paths: [
      "M8 10H40V38H8Z",
      "M14 18L21 24L14 30",
      "M25 30H33"
    ]
  }),
  "com.system.root": Object.freeze({
    glyph: "⟲",
    accent: "#9A414A",
    paths: [
      "M24 5L40 12V22C40 32 33 39 24 44C15 39 8 32 8 22V12Z",
      "M17 25A8 8 0 1 0 20 18",
      "M17 12V19H24"
    ]
  }),
  "com.system.settings": Object.freeze({
    glyph: "⚙",
    accent: "#65727E",
    paths: [
      "M24 7V12",
      "M24 36V41",
      "M7 24H12",
      "M36 24H41",
      "M12 12L16 16",
      "M32 32L36 36",
      "M36 12L32 16",
      "M16 32L12 36",
      "M24 14A10 10 0 1 0 24 34A10 10 0 1 0 24 14Z",
      "M24 20A4 4 0 1 0 24 28A4 4 0 1 0 24 20Z"
    ]
  }),
  "com.system.windows": Object.freeze({
    glyph: "▣",
    accent: "#8A624E",
    paths: [
      "M7 10H41V38H7Z",
      "M7 17H41",
      "M15 17V38",
      "M24 24H35",
      "M24 30H35"
    ]
  }),
  "com.baklava.permission-center": Object.freeze({
    glyph: "✓",
    accent: "#397C63",
    paths: ["M24 5L39 12V23C39 32 32 39 24 43C16 39 9 32 9 23V12Z", "M16 24L22 30L33 18"]
  }),
  "com.baklava.permission-lab": Object.freeze({
    glyph: "◇",
    accent: "#397A91",
    paths: ["M24 6L41 24L24 42L7 24Z", "M24 15V26", "M24 33V34"]
  }),
  "com.baklava.kernel-stress-lab": Object.freeze({
    glyph: "⌁",
    accent: "#9A6845",
    paths: ["M8 26H15L20 13L28 36L33 23H40", "M8 41H40"]
  }),
  "com.baklava.privilege-probe": Object.freeze({
    glyph: "⬡",
    accent: "#8C5D79",
    paths: ["M24 5L39 14V34L24 43L9 34V14Z", "M24 15V27", "M24 33V34"]
  }),
  "com.baklava.redteam-lab": Object.freeze({
    glyph: "⚔",
    accent: "#A94D59",
    paths: [
      "M12 8L36 32",
      "M36 8L12 32",
      "M8 8L17 11L11 17Z",
      "M40 8L31 11L37 17Z",
      "M8 40L17 37L11 31Z",
      "M40 40L31 37L37 31Z"
    ]
  })
});

const FALLBACK = Object.freeze({
  glyph: "◇",
  accent: "#596477",
  paths: ["M24 7L39 24L24 41L9 24Z"]
});

export function getSystemAppIcon(appId) {
  return ICONS[String(appId || "")] || FALLBACK;
}

export function createSystemAppIcon(documentRef, appId) {
  if (!documentRef?.createElementNS) {
    throw new TypeError("An SVG-capable document is required");
  }
  const definition = getSystemAppIcon(appId);
  const svg = documentRef.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 48 48");
  svg.setAttribute("width", "28");
  svg.setAttribute("height", "28");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const pathData of definition.paths) {
    const path = documentRef.createElementNS(SVG_NS, "path");
    path.setAttribute("d", pathData);
    svg.append(path);
  }
  for (const [cx, cy, radius] of definition.circles || []) {
    const circle = documentRef.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", String(cx));
    circle.setAttribute("cy", String(cy));
    circle.setAttribute("r", String(radius));
    svg.append(circle);
  }
  return svg;
}
