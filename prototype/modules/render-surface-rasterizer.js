import { encodeRtosEnvelope } from "./rtos-wire-format.js?v=0.9.11";

const MAX_TREE_BYTES = 8 * 1024 * 1024;
const MAX_CAPTURE_PIXELS = 12 * 1024 * 1024;
const MAX_TOTAL_CAPTURE_PIXELS = 32 * 1024 * 1024;
const MIN_SEMANTIC_BYTES = 20 * 1024;
const MIN_DOM_ELEMENTS = 64;
const MIN_SAVINGS_RATIO = 0.18;
const MIN_SAVINGS_BYTES = 512;
const MAX_CAPTURE_ELEMENTS = 5000;
const MAX_CAPTURE_TEXT_CHARACTERS = 120000;
const RASTER_CLASS = "baklava-rasterized-surface";
const RASTER_BARRIER_SELECTOR = "audio,iframe,object,embed,[contenteditable='true'],[data-system-ui-component='EditorField'],[data-design-anchored-dialog],[data-design-popup-root],[data-design-viewport-optimized='true']";
const hiddenStyleByDocument = new WeakMap();
const liveSurfaces = new WeakMap();
const encoder = new TextEncoder();

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function shouldRasterizeSurface(sourceBytes, imageBytes) {
  if (!Number.isFinite(sourceBytes) || !Number.isFinite(imageBytes) || sourceBytes <= 0 || imageBytes < 0) return false;
  return sourceBytes - imageBytes >= Math.max(MIN_SAVINGS_BYTES, sourceBytes * MIN_SAVINGS_RATIO);
}

function buildSemanticIndex(tree) {
  const entries = new Map();
  let visited = 0;
  function visit(node, path) {
    if (!isRecord(node) || node.kind !== "component" || !Array.isArray(node.children)) return 0;
    if (++visited > 5000) return 0;
    let localBytes = 0;
    try {
      localBytes = encoder.encode(encodeRtosEnvelope({
        kind: node.kind, component: node.component, props: node.props || {}, children: []
      }, MAX_TREE_BYTES)).byteLength;
    } catch { localBytes = encoder.encode(JSON.stringify({ component: node.component, props: node.props || {} })).byteLength; }
    let subtreeBytes = localBytes + 2;
    node.children.forEach((child, index) => {
      subtreeBytes += visit(child, path + "." + index) + (index ? 1 : 0);
    });
    entries.set(path, { estimatedBytes: subtreeBytes, component: node.component, node });
    return subtreeBytes;
  }
  visit(tree, "0");
  return entries;
}

function exactSemanticBytes(semantic) {
  try { return encoder.encode(encodeRtosEnvelope(semantic.node, MAX_TREE_BYTES)).byteLength; }
  catch { return encoder.encode(JSON.stringify(semantic.node)).byteLength; }
}

function countElements(root, stopAt = MIN_DOM_ELEMENTS + 1) {
  let count = 0;
  const stack = [...(root.children || [])];
  while (stack.length && count < stopAt) {
    const node = stack.pop();
    if (!node || node.nodeType !== 1) continue;
    count++;
    for (const child of node.children || []) stack.push(child);
  }
  return count;
}

function isRasterBarrier(element) {
  return Boolean(element?.matches?.(RASTER_BARRIER_SELECTOR));
}

function hasUnsupportedDescendant(root) {
  return isRasterBarrier(root) || Boolean(root.querySelector?.(RASTER_BARRIER_SELECTOR));
}

function documentRefBase(element) {
  return element.ownerDocument?.baseURI || element.ownerDocument?.location?.href || "http://localhost/";
}

function hasMultipleCssLayers(value) {
  let depth = 0;
  for (const character of String(value || "")) {
    if (character === "(") depth++;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (character === "," && depth === 0) return true;
  }
  return false;
}

function isCandidate(element, semantic, view) {
  if (!semantic || semantic.estimatedBytes < MIN_SEMANTIC_BYTES || !element ||
      element.nodeType !== 1 || !element.children?.length || hasUnsupportedDescendant(element)) return false;
  const tag = String(element.tagName || "").toLowerCase();
  if (["html", "body", "input", "textarea", "select", "button", "label"].includes(tag)) return false;
  const active = element.ownerDocument?.activeElement;
  if (active && (active.matches?.("input,textarea,select,[contenteditable='true']") || active.isContentEditable) &&
      element.contains(active)) return false;
  const selection = element.ownerDocument?.getSelection?.();
  if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    const start = range.startContainer?.nodeType === 1 ? range.startContainer : range.startContainer?.parentElement;
    const end = range.endContainer?.nodeType === 1 ? range.endContainer : range.endContainer?.parentElement;
    if (element.contains(start) || element.contains(end)) return false;
  }
  if (countElements(element) < MIN_DOM_ELEMENTS) return false;
  const rect = element.getBoundingClientRect?.();
  const width = Math.ceil(Number(rect?.width) || 0);
  const height = Math.ceil(Number(rect?.height) || 0);
  if (width < 32 || height < 32 || width * height > MAX_CAPTURE_PIXELS) return false;
  const style = view?.getComputedStyle?.(element);
  if (!style || style.display === "none" || style.visibility === "hidden" ||
      style.position === "fixed" || style.position === "absolute" ||
      style.backdropFilter !== "none" || style.mixBlendMode !== "normal" ||
      (style.backgroundImage && style.backgroundImage !== "none" &&
        !style.backgroundImage.startsWith("linear-gradient("))) return false;
  const ownRadii = [style.borderTopLeftRadius, style.borderTopRightRadius,
    style.borderBottomRightRadius, style.borderBottomLeftRadius];
  if (ownRadii.some(value => String(value).includes("%") || /\s/.test(String(value).trim()))) return false;
  // Absolute descendants are paintable only when their containing block stays
  // inside this captured subtree; fixed-position descendants are excluded.
  for (const child of [element, ...(element.querySelectorAll?.("*") || [])]) {
    const childStyle = view.getComputedStyle(child);
    const before = view.getComputedStyle(child, "::before").content;
    const after = view.getComputedStyle(child, "::after").content;
    const radii = [childStyle.borderTopLeftRadius, childStyle.borderTopRightRadius,
      childStyle.borderBottomRightRadius, childStyle.borderBottomLeftRadius];
    if (radii.some(value => String(value).includes("%") || /\s/.test(String(value).trim())) ||
        (before && before !== "none" && before !== "normal") ||
        (after && after !== "none" && after !== "normal") ||
        childStyle.textShadow !== "none" ||
        (childStyle.outlineStyle !== "none" && childStyle.outlineStyle !== "solid") ||
        String(childStyle.boxShadow || "").includes("inset") || hasMultipleCssLayers(childStyle.boxShadow) ||
        childStyle.direction !== "ltr" || childStyle.zIndex !== "auto" ||
        [childStyle.borderTopStyle, childStyle.borderRightStyle, childStyle.borderBottomStyle,
          childStyle.borderLeftStyle].some(value => !["solid", "none", "outset", "inset"].includes(value)) ||
        childStyle.clipPath !== "none" || childStyle.maskImage !== "none" ||
        childStyle.writingMode !== "horizontal-tb" || childStyle.transform?.startsWith("matrix3d(") ||
        (childStyle.transform?.startsWith("matrix(") && (() => {
          const values = childStyle.transform.slice(7, -1).split(",").map(Number);
          return Math.abs((values[0] ?? 1) - 1) > 0.001 || Math.abs(values[1] || 0) > 0.001 ||
            Math.abs(values[2] || 0) > 0.001 || Math.abs((values[3] ?? 1) - 1) > 0.001;
        })()) ||
        childStyle.backdropFilter !== "none" || childStyle.mixBlendMode !== "normal" ||
        (childStyle.backgroundImage && childStyle.backgroundImage !== "none" &&
          !childStyle.backgroundImage.startsWith("linear-gradient("))) return false;
    const childTag = String(child.tagName || "").toLowerCase();
    if (childTag === "select" || (childTag === "input" &&
        !["text", "search", "email", "url", "tel", "password", "number", "checkbox", "radio"].includes(String(child.type || "text").toLowerCase()))) return false;
    if (childTag === "img" && (!child.complete || child.naturalWidth <= 0)) return false;
    if (childTag === "video" && (child.controls || child.readyState < 2 || child.videoWidth <= 0 || child.videoHeight <= 0)) return false;
    if (child.namespaceURI === "http://www.w3.org/2000/svg" && childTag === "image") {
      const href = child.getAttribute("href") || child.getAttributeNS("http://www.w3.org/1999/xlink", "href") || "";
      if (href) {
        try {
          const parsed = new URL(href, documentRefBase(element));
          const origin = element.ownerDocument?.defaultView?.location?.origin;
          if (parsed.protocol !== "data:" && parsed.protocol !== "blob:" && parsed.origin !== origin) return false;
        } catch { return false; }
      }
    }
    if (childStyle.order !== "0") return false;
    if (childStyle.position === "fixed") return false;
    if (childStyle.position !== "absolute") continue;
    let parent = child.parentElement;
    let containingBlockFound = false;
    while (parent && parent !== element) {
      if (view.getComputedStyle(parent).position !== "static") { containingBlockFound = true; break; }
      parent = parent.parentElement;
    }
    if (!containingBlockFound) return false;
  }
  return true;
}

function isTransparent(color) {
  return !color || color === "transparent" || color === "rgba(0, 0, 0, 0)";
}

function roundedPath(context, x, y, width, height, style) {
  const radii = [
    parseFloat(style.borderTopLeftRadius) || 0,
    parseFloat(style.borderTopRightRadius) || 0,
    parseFloat(style.borderBottomRightRadius) || 0,
    parseFloat(style.borderBottomLeftRadius) || 0
  ].map(radius => Math.max(0, Math.min(radius, Math.min(width, height) / 2)));
  context.beginPath();
  if (typeof context.roundRect === "function") {
    context.roundRect(x, y, width, height, radii);
  } else {
    context.rect(x, y, width, height);
  }
}

function parseLinearGradient(backgroundImage, context, rect) {
  const match = String(backgroundImage || "").match(/^linear-gradient\((.*)\)$/i);
  if (!match) return null;
  const parts = match[1].split(/,(?![^()]*\))/).map(value => value.trim());
  if (parts.length < 2) return null;
  let angle = 180;
  if (/^-?[\d.]+deg$/i.test(parts[0])) angle = Number.parseFloat(parts.shift());
  else if (/^(to\s+)/i.test(parts[0])) {
    const direction = parts.shift().toLowerCase();
    angle = direction.includes("right") ? 90 : direction.includes("left") ? 270 : direction.includes("bottom") ? 180 : 0;
  }
  const radians = (angle - 90) * Math.PI / 180;
  const half = Math.abs(rect.width * Math.cos(radians)) / 2 + Math.abs(rect.height * Math.sin(radians)) / 2;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const gradient = context.createLinearGradient(
    cx - Math.cos(radians) * half, cy - Math.sin(radians) * half,
    cx + Math.cos(radians) * half, cy + Math.sin(radians) * half
  );
  for (let index = 0; index < parts.length; index++) {
    const stop = parts[index].match(/^(.*?)(?:\s+([\d.]+%))?$/);
    if (!stop) continue;
    const color = stop[1].trim();
    const offset = stop[2] ? Number.parseFloat(stop[2]) / 100 : index / (parts.length - 1);
    try { gradient.addColorStop(Math.max(0, Math.min(1, offset)), color); }
    catch { return null; }
  }
  return gradient;
}

function drawShadow(context, box, style) {
  const value = style.boxShadow;
  if (!value || value === "none" || value.includes("inset")) return;
  const color = value.match(/(rgba?\([^)]*\)|#[\da-f]{3,8}|[a-z]+)(?=\s|$)/i)?.[1];
  const numbers = [...value.matchAll(/(-?[\d.]+)px/g)].map(match => Number(match[1]));
  if (!color || numbers.length < 2 || (numbers.length > 3 && numbers[3] !== 0)) return;
  context.shadowColor = color;
  context.shadowOffsetX = numbers[0];
  context.shadowOffsetY = numbers[1];
  context.shadowBlur = numbers[2] || 0;
  roundedPath(context, box.left, box.top, box.width, box.height, style);
  context.fillStyle = "rgba(0,0,0,0.01)";
  context.fill();
  context.shadowColor = "transparent";
  context.shadowBlur = 0;
  context.shadowOffsetX = 0;
  context.shadowOffsetY = 0;
}

function drawBox(context, element, style, rect, backgroundOverride = null) {
  drawShadow(context, rect, style);
  const background = backgroundOverride?.color ?? style.backgroundColor;
  const backgroundImage = backgroundOverride?.image ?? style.backgroundImage;
  const gradient = backgroundImage && backgroundImage !== "none"
    ? parseLinearGradient(backgroundImage, context, rect) : null;
  if (backgroundImage && backgroundImage !== "none" && !gradient) {
    throw new Error("Raster painter cannot reproduce this background image");
  }
  if (!isTransparent(background) || gradient) {
    roundedPath(context, rect.left, rect.top, rect.width, rect.height, style);
    context.fillStyle = gradient || background;
    context.fill();
  }
  const borderWidths = [
    parseFloat(style.borderTopWidth) || 0,
    parseFloat(style.borderRightWidth) || 0,
    parseFloat(style.borderBottomWidth) || 0,
    parseFloat(style.borderLeftWidth) || 0
  ];
  const borderWidth = Math.max(...borderWidths);
  if (borderWidth > 0) {
    const colors = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor];
    if (borderWidths.every(width => width === borderWidths[0]) && colors.every(color => color === colors[0])) {
      roundedPath(context, rect.left + borderWidth / 2, rect.top + borderWidth / 2,
        Math.max(0, rect.width - borderWidth), Math.max(0, rect.height - borderWidth), style);
      context.lineWidth = borderWidth;
      context.strokeStyle = colors[0];
      context.stroke();
    } else {
      context.fillStyle = style.borderTopColor;
      context.fillRect(rect.left, rect.top, rect.width, borderWidths[0]);
      context.fillStyle = style.borderRightColor;
      context.fillRect(rect.right - borderWidths[1], rect.top, borderWidths[1], rect.height);
      context.fillStyle = style.borderBottomColor;
      context.fillRect(rect.left, rect.bottom - borderWidths[2], rect.width, borderWidths[2]);
      context.fillStyle = style.borderLeftColor;
      context.fillRect(rect.left, rect.top, borderWidths[3], rect.height);
    }
  }
  if (style.outlineStyle && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) {
    const outlineWidth = parseFloat(style.outlineWidth);
    const offset = parseFloat(style.outlineOffset) || 0;
    roundedPath(context, rect.left - offset - outlineWidth / 2, rect.top - offset - outlineWidth / 2,
      rect.width + 2 * (offset + outlineWidth / 2), rect.height + 2 * (offset + outlineWidth / 2), style);
    context.lineWidth = outlineWidth;
    context.strokeStyle = style.outlineColor;
    context.stroke();
  }
}

function textTransform(text, transform) {
  if (transform === "uppercase") return text.toLocaleUpperCase();
  if (transform === "lowercase") return text.toLocaleLowerCase();
  if (transform === "capitalize") return text.replace(/\b\p{L}/gu, value => value.toLocaleUpperCase());
  return text;
}

function drawTextNode(context, node, rootRect, documentRef, count, opacityOverride = null) {
  const text = node.nodeValue || "";
  if (!text.trim()) return;
  if (count.characters + text.length > MAX_CAPTURE_TEXT_CHARACTERS) {
    throw new RangeError("Raster text capture exceeds the configured character limit");
  }
  const parent = node.parentElement;
  if (!parent) return;
  const style = documentRef.defaultView.getComputedStyle(parent);
  if (style.display === "none" || style.visibility === "hidden" || Number.parseFloat(opacityOverride ?? style.opacity) === 0) return;
  context.font = style.font || `${style.fontStyle} ${style.fontVariant} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.fillStyle = style.color;
  context.textBaseline = "alphabetic";
  context.direction = style.direction || "inherit";
  if ("letterSpacing" in context) context.letterSpacing = style.letterSpacing || "0px";
  const fontSize = Number.parseFloat(style.fontSize) || 12;
  const lineHeight = style.lineHeight === "normal" ? fontSize * 1.2 : Number.parseFloat(style.lineHeight) || fontSize * 1.2;
  const fontMetrics = context.measureText("Hg");
  const fontBoxAscent = fontMetrics.fontBoundingBoxAscent || fontMetrics.actualBoundingBoxAscent || fontSize * 0.8;
  const fontBoxDescent = fontMetrics.fontBoundingBoxDescent || fontMetrics.actualBoundingBoxDescent || fontSize * 0.2;
  const groups = [];
  const range = documentRef.createRange();
  for (let offset = 0; offset < text.length && count.characters < MAX_CAPTURE_TEXT_CHARACTERS;) {
    const code = text.codePointAt(offset);
    const length = code > 0xffff ? 2 : 1;
    range.setStart(node, offset);
    range.setEnd(node, offset + length);
    const rects = [...range.getClientRects()];
    const rect = rects[0];
    if (rect && rect.width > 0 && rect.height > 0) {
      const top = rect.top - rootRect.top;
      let group = groups[groups.length - 1];
      if (!group || Math.abs(group.top - top) > 1.25 || rect.left - rootRect.left < group.lastRight - 1) {
        group = { top, x: rect.left - rootRect.left, lastRight: rect.right - rootRect.left, value: "" };
        groups.push(group);
      }
      group.value += text.slice(offset, offset + length);
      group.lastRight = rect.right - rootRect.left;
    } else if (text[offset] === "\n") {
      groups.push({ top: NaN, value: "" });
    }
    offset += length;
    count.characters += length;
  }
  for (const group of groups) {
    if (!group.value) continue;
    const value = textTransform(group.value, style.textTransform);
    const baseline = group.top + Math.max(0, (lineHeight - fontBoxAscent - fontBoxDescent) / 2) + fontBoxAscent;
    context.fillText(value, group.x, baseline);
    const decoration = style.textDecorationLine || style.textDecoration;
    if (decoration?.includes("underline") || decoration?.includes("line-through")) {
      const width = context.measureText(value).width;
      context.strokeStyle = style.textDecorationColor || style.color;
      context.lineWidth = Math.max(1, fontSize / 14);
      if (decoration.includes("underline")) {
        context.beginPath(); context.moveTo(group.x, baseline + Math.max(1, fontSize * 0.1));
        context.lineTo(group.x + width, baseline + Math.max(1, fontSize * 0.1)); context.stroke();
      }
      if (decoration.includes("line-through")) {
        context.beginPath(); context.moveTo(group.x, baseline - fontSize * 0.32);
        context.lineTo(group.x + width, baseline - fontSize * 0.32); context.stroke();
      }
    }
  }
}

async function drawSvgElement(context, element, rect, rootRect, view) {
  const xml = new view.XMLSerializer().serializeToString(element);
  const blob = new view.Blob([xml], { type: "image/svg+xml;charset=utf-8" });
  const url = view.URL.createObjectURL(blob);
  try {
    const image = await loadImage(view, url);
    context.drawImage(image, rect.left - rootRect.left, rect.top - rootRect.top, rect.width, rect.height);
  } finally { view.URL.revokeObjectURL(url); }
}

function fitMediaRect(box, sourceWidth, sourceHeight, objectFit = "fill") {
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) return box;
  if (objectFit === "fill") return box;
  let width = sourceWidth;
  let height = sourceHeight;
  if (objectFit === "cover" || objectFit === "contain" || objectFit === "scale-down") {
    let scale = objectFit === "cover"
      ? Math.max(box.width / sourceWidth, box.height / sourceHeight)
      : Math.min(box.width / sourceWidth, box.height / sourceHeight);
    if (objectFit === "scale-down") scale = Math.min(1, scale);
    width *= scale;
    height *= scale;
  } else if (objectFit === "none") {
    width = sourceWidth;
    height = sourceHeight;
  } else {
    throw new Error("Raster painter cannot reproduce this media object-fit");
  }
  return { x: box.left + (box.width - width) / 2, y: box.top + (box.height - height) / 2, width, height };
}

async function paintElement(context, element, rootRect, documentRef, count, rootElement, childOpacity, isRoot = false) {
  if (++count.elements > MAX_CAPTURE_ELEMENTS) {
    throw new RangeError("Raster DOM capture exceeds the configured element limit");
  }
  const view = documentRef.defaultView;
  const style = view.getComputedStyle(element);
  const opacityOverride = !isRoot && element.parentElement === rootElement && childOpacity?.has(element)
    ? childOpacity.get(element) : null;
  if (style.display === "none" || style.visibility === "hidden" || Number.parseFloat(opacityOverride ?? style.opacity) === 0) return;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const box = {
    left: rect.left - rootRect.left, top: rect.top - rootRect.top,
    right: rect.right - rootRect.left, bottom: rect.bottom - rootRect.top,
    width: rect.width, height: rect.height
  };
  context.save();
  context.globalAlpha *= Math.max(0, Math.min(1, Number.parseFloat(opacityOverride ?? style.opacity) || 1));
  if (style.filter && style.filter !== "none") context.filter = style.filter;
  const rootStyle = isRoot ? { image: element.__baklavaOriginalRasterBackground?.image,
    color: element.__baklavaOriginalRasterBackground?.color } : null;
  drawBox(context, element, style, box, rootStyle);
  const overflowClips = [style.overflowX, style.overflowY].some(value => ["hidden", "clip", "auto", "scroll"].includes(value));
  if (overflowClips) {
    roundedPath(context, box.left, box.top, box.width, box.height, style);
    context.clip();
  }

  const tag = String(element.tagName || "").toLowerCase();
  if (tag === "img") {
    const image = element;
    if (image.complete && image.naturalWidth > 0) {
      const target = fitMediaRect(box, image.naturalWidth, image.naturalHeight, style.objectFit || "fill");
      context.save();
      if (style.objectFit === "cover") {
        roundedPath(context, box.left, box.top, box.width, box.height, style);
        context.clip();
      }
      context.drawImage(image, target.x, target.y, target.width, target.height);
      context.restore();
    }
  } else if (tag === "video") {
    if (element.readyState >= 2 && element.videoWidth > 0 && element.videoHeight > 0) {
      const target = fitMediaRect(box, element.videoWidth, element.videoHeight, style.objectFit || "fill");
      context.save();
      if (style.objectFit === "cover") {
        roundedPath(context, box.left, box.top, box.width, box.height, style);
        context.clip();
      }
      context.drawImage(element, target.x, target.y, target.width, target.height);
      context.restore();
    }
  } else if (tag === "canvas") {
    const target = fitMediaRect(box, element.width, element.height, style.objectFit || "fill");
    context.drawImage(element, target.x, target.y, target.width, target.height);
  } else if (element.namespaceURI === "http://www.w3.org/2000/svg" && tag === "svg") {
    await drawSvgElement(context, element, rect, rootRect, view);
    context.restore();
    return;
  } else if (tag === "input" || tag === "textarea") {
    const type = tag === "input" ? String(element.type || "text").toLowerCase() : "textarea";
    if (type === "checkbox" || type === "radio") {
      const centerX = box.left + box.width / 2;
      const centerY = box.top + box.height / 2;
      const radius = Math.max(2, Math.min(box.width, box.height) * 0.32);
      context.save();
      context.beginPath();
      context.arc(centerX, centerY, radius, 0, Math.PI * 2);
      context.fillStyle = style.accentColor && style.accentColor !== "auto" ? style.accentColor : style.color;
      context.strokeStyle = style.borderColor || style.color;
      context.lineWidth = Math.max(1, Number.parseFloat(style.borderTopWidth) || 1);
      if (type === "radio") {
        context.stroke();
        if (element.checked) {
          context.beginPath(); context.arc(centerX, centerY, radius * 0.52, 0, Math.PI * 2); context.fill();
        }
      } else {
        roundedPath(context, centerX - radius, centerY - radius, radius * 2, radius * 2, style);
        context.stroke();
        if (element.checked) {
          context.beginPath();
          context.moveTo(centerX - radius * 0.55, centerY);
          context.lineTo(centerX - radius * 0.12, centerY + radius * 0.42);
          context.lineTo(centerX + radius * 0.62, centerY - radius * 0.48);
          context.strokeStyle = style.accentColor && style.accentColor !== "auto" ? style.accentColor : style.color;
          context.lineWidth = Math.max(1.5, radius * 0.32);
          context.lineCap = "round"; context.lineJoin = "round"; context.stroke();
        }
      }
      context.restore();
    } else {
      let value = element.value || element.placeholder || "";
      if (type === "password") value = "•".repeat(String(value).length);
      if (value) {
        const padding = Number.parseFloat(style.paddingLeft) || 4;
        const fontSize = Number.parseFloat(style.fontSize) || 12;
        context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        context.fillStyle = !element.value && element.placeholder
          ? documentRef.defaultView.getComputedStyle(element, "::placeholder").color || style.color
          : style.color;
        context.textBaseline = "alphabetic";
        context.fillText(String(value), box.left + padding, box.top + box.height / 2 + fontSize * 0.32);
      }
    }
  }

  if (tag !== "textarea" && tag !== "input" && tag !== "select") {
    for (const child of element.childNodes || []) {
      if (child.nodeType === 3) drawTextNode(context, child, rootRect, documentRef, count, opacityOverride);
    }
  }

  for (const child of element.children || []) await paintElement(context, child, rootRect, documentRef, count,
    rootElement, childOpacity, false);
  context.restore();
}

async function captureWebp(element, documentRef, childOpacity, originalBackground) {
  const view = documentRef.defaultView;
  const rect = element.getBoundingClientRect();
  const width = Math.ceil(rect.width);
  const height = Math.ceil(rect.height);
  const scale = Math.max(1, Math.min(2, Number(view.devicePixelRatio) || 1));
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  const pixels = pixelWidth * pixelHeight;
  if (pixels > MAX_CAPTURE_PIXELS) throw new RangeError("Raster surface exceeds the pixel budget");
  const canvas = documentRef.createElement("canvas");
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) throw new Error("2D canvas is unavailable");
  context.scale(scale, scale);
  const count = { elements: 0, characters: 0 };
  const original = element.__baklavaOriginalRasterBackground;
  element.__baklavaOriginalRasterBackground = originalBackground;
  try { await paintElement(context, element, rect, documentRef, count, element, childOpacity, true); }
  finally { element.__baklavaOriginalRasterBackground = original; }
  const blob = await new Promise((resolve, reject) => {
    try { canvas.toBlob(result => result ? resolve(result) : reject(new Error("Canvas encoder returned an empty image")), "image/webp", 0.99); }
    catch (error) { reject(error); }
  });
  if (blob.type !== "image/webp") throw new Error("Browser did not provide the requested WebP encoder");
  return { blob, width, height, pixels, elements: count.elements, characters: count.characters };
}

function ensureHiddenStyle(documentRef) {
  if (hiddenStyleByDocument.has(documentRef)) return hiddenStyleByDocument.get(documentRef);
  const style = documentRef.createElement("style");
  style.dataset.baklavaRasterizer = "true";
  style.textContent = `.${RASTER_CLASS} > *{opacity:0!important}`;
  (documentRef.head || documentRef.documentElement).appendChild(style);
  hiddenStyleByDocument.set(documentRef, style);
  return style;
}

function selectCandidates(mount, semanticIndex, documentRef) {
  const view = documentRef.defaultView;
  const chosen = [];
  const visit = element => {
    if (isRasterBarrier(element)) return;
    const path = element.dataset?.renderNodePath;
    const semantic = semanticIndex.get(path);
    if (semantic && semantic.estimatedBytes >= MIN_SEMANTIC_BYTES && isCandidate(element, semantic, view)) {
      const measured = { ...semantic, bytes: exactSemanticBytes(semantic) };
      if (measured.bytes >= MIN_SEMANTIC_BYTES) {
        chosen.push({ element, path, semantic: measured });
        return;
      }
    }
    for (const child of element.children || []) visit(child);
  };
  if (mount?.dataset?.renderNodePath) visit(mount);
  for (const child of mount?.children || []) visit(child);
  return chosen;
}

function scheduleSurfaceRefresh(record, delay = 45) {
  if (record.disposed || record.refreshTimer) return;
  record.refreshTimer = record.view.setTimeout(async () => {
    record.refreshTimer = 0;
    if (record.disposed || !record.element.isConnected) return disposeRecord(record);
    try { await refreshSurface(record); }
    catch (error) {
      record.error = String(error?.message || error);
      restoreSemanticVisual(record);
      // A stale/tainted frame is not allowed to blank the working DOM surface.
    }
    const animated = record.element.getAnimations?.({ subtree: true })?.some(animation => animation.playState === "running");
    const playingVideo = [...(record.element.querySelectorAll?.("video") || [])].some(video => !video.paused && !video.ended);
    const hasCanvas = Boolean(record.element.querySelector?.("canvas"));
    const animatedSvg = Boolean(record.element.querySelector?.("svg animate,svg animateTransform,svg set"));
    if (animated || playingVideo || hasCanvas || animatedSvg) scheduleSurfaceRefresh(record, 100);
  }, delay);
}

async function refreshSurface(record) {
  const active = record.documentRef.activeElement;
  if (active && (active.matches?.("input,textarea,select,[contenteditable='true']") ||
      active.isContentEditable) && record.element.contains(active)) {
    restoreSemanticVisual(record);
    return false;
  }
  const selection = record.documentRef.getSelection?.();
  if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    const start = range.startContainer?.nodeType === 1 ? range.startContainer : range.startContainer?.parentElement;
    const end = range.endContainer?.nodeType === 1 ? range.endContainer : range.endContainer?.parentElement;
    if (record.element.contains(start) || record.element.contains(end)) {
      restoreSemanticVisual(record);
      return false;
    }
  }
  // Re-read the true direct-child opacity with the raster suppression rule
  // temporarily removed. The class is restored in the same task, before paint.
  const wasApplied = record.element.classList.contains(RASTER_CLASS);
  if (wasApplied) record.element.classList.remove(RASTER_CLASS);
  try {
    record.childOpacity.clear();
    for (const child of record.element.children || []) {
      record.childOpacity.set(child, record.view.getComputedStyle(child).opacity);
    }
  } finally {
    if (wasApplied) record.element.classList.add(RASTER_CLASS);
  }
  const result = await captureWebp(record.element, record.documentRef, record.childOpacity, record.originalBackground);
  if (!record.applied && !shouldRasterizeSurface(record.semanticBytes, result.blob.size)) return false;
  if (record.applied && !shouldRasterizeSurface(record.semanticBytes, result.blob.size)) {
    // A changed frame that no longer wins the byte comparison must return to
    // live DOM painting; never keep showing a stale bitmap.
    restoreSemanticVisual(record);
    return false;
  }
  const nextUrl = record.view.URL.createObjectURL(result.blob);
  const previousUrl = record.imageUrl;
  record.element.style.backgroundImage = `url("${nextUrl}")`;
  record.element.classList.add(RASTER_CLASS);
  record.element.style.backgroundPosition = "center center";
  record.element.style.backgroundRepeat = "no-repeat";
  record.element.style.backgroundSize = "100% 100%";
  record.imageUrl = nextUrl;
  record.lastBlobBytes = result.blob.size;
  record.pixels = result.pixels;
  record.applied = true;
  if (previousUrl) record.view.URL.revokeObjectURL(previousUrl);
  return true;
}

function restoreSemanticVisual(record) {
  if (!record?.applied) return;
  record.element.classList.remove(RASTER_CLASS);
  record.element.style.backgroundImage = record.originalBackgroundImage;
  record.element.style.backgroundPosition = record.originalBackgroundPosition;
  record.element.style.backgroundRepeat = record.originalBackgroundRepeat;
  record.element.style.backgroundSize = record.originalBackgroundSize;
  if (record.imageUrl) record.view.URL.revokeObjectURL(record.imageUrl);
  record.imageUrl = null;
  record.applied = false;
}

function disposeRecord(record) {
  if (!record || record.disposed) return;
  record.disposed = true;
  if (record.refreshTimer) record.view.clearTimeout(record.refreshTimer);
  record.observer?.disconnect();
  record.resizeObserver?.disconnect();
  for (const [type, listener] of record.listeners) record.element.removeEventListener(type, listener, true);
  if (record.documentSelectionListener) record.documentRef.removeEventListener("selectionchange", record.documentSelectionListener, true);
  restoreSemanticVisual(record);
  liveSurfaces.delete(record.element);
}

/**
 * Rasterizes only complex subtrees when their real WebP frame is materially
 * smaller than their tagged semantic RTOS payload. The DOM is retained beneath
 * the background frame: hit-testing, focus, form controls and relative pointer
 * coordinates therefore continue to target the original elements. Mutations,
 * input, pointer movement, resize and active animations refresh the image.
 */
export async function rasterizeOversizedRenderSurface(mount, tree, {
  documentRef = mount?.ownerDocument,
  maxTotalPixels = MAX_TOTAL_CAPTURE_PIXELS
} = {}) {
  const baseStats = { rasterizedNodes: 0, rasterBytes: 0, rasterPixels: 0, rasterSavingsBytes: 0,
    rasterCandidates: 0, rasterFailures: 0, rasterErrors: [], rasterComparisons: [], rasterFormat: "webp-canvas-2d" };
  if (!mount || !documentRef?.defaultView?.getComputedStyle || !documentRef.createElement) {
    return Object.freeze({ ...baseStats });
  }
  const semanticIndex = buildSemanticIndex(tree);
  const candidates = selectCandidates(mount, semanticIndex, documentRef);
  baseStats.rasterCandidates = candidates.length;
  if (!candidates.length) return Object.freeze({ ...baseStats });
  ensureHiddenStyle(documentRef);
  let totalPixels = 0;
  const view = documentRef.defaultView;
  for (const candidate of candidates) {
    if (totalPixels >= maxTotalPixels) break;
    const element = candidate.element;
    const old = liveSurfaces.get(element);
    if (old) disposeRecord(old);
    const childOpacity = new Map();
    for (const child of element.children || []) {
      childOpacity.set(child, view.getComputedStyle(child).opacity);
    }
    const record = {
      element, documentRef, view, semanticBytes: candidate.semantic.bytes,
      childOpacity,
      originalBackground: {
        image: view.getComputedStyle(element).backgroundImage,
        color: view.getComputedStyle(element).backgroundColor,
        position: element.style.backgroundPosition,
        repeat: element.style.backgroundRepeat,
        size: element.style.backgroundSize
      },
      originalBackgroundImage: element.style.backgroundImage,
      originalBackgroundPosition: element.style.backgroundPosition,
      originalBackgroundRepeat: element.style.backgroundRepeat,
      originalBackgroundSize: element.style.backgroundSize,
      imageUrl: null, applied: false, disposed: false, refreshTimer: 0,
      observer: null, resizeObserver: null, listeners: [], lastBlobBytes: 0, pixels: 0
    };
    liveSurfaces.set(element, record);
    try {
      const captured = await captureWebp(element, documentRef, childOpacity, record.originalBackground);
      if (totalPixels + captured.pixels > maxTotalPixels) { disposeRecord(record); continue; }
      const savings = candidate.semantic.bytes - captured.blob.size;
      if (baseStats.rasterComparisons.length < 5) baseStats.rasterComparisons.push({
        sourceBytes: candidate.semantic.bytes, imageBytes: captured.blob.size, savingsBytes: savings
      });
      if (!shouldRasterizeSurface(candidate.semantic.bytes, captured.blob.size)) {
        disposeRecord(record);
        continue;
      }
      const imageUrl = view.URL.createObjectURL(captured.blob);
      element.style.backgroundImage = `url("${imageUrl}")`;
      element.style.backgroundPosition = "center center";
      element.style.backgroundRepeat = "no-repeat";
      element.style.backgroundSize = "100% 100%";
      element.classList.add(RASTER_CLASS);
      record.imageUrl = imageUrl;
      record.applied = true;
      record.lastBlobBytes = captured.blob.size;
      record.pixels = captured.pixels;
      totalPixels += captured.pixels;

      const refresh = () => scheduleSurfaceRefresh(record);
      for (const type of ["input", "change", "click", "pointerup", "pointermove", "pointercancel", "scroll", "focusin", "focusout", "animationstart", "animationend", "transitionend", "timeupdate", "playing", "pause", "ended", "loadeddata", "load"]) {
        element.addEventListener(type, refresh, true);
        record.listeners.push([type, refresh]);
      }
      record.documentSelectionListener = refresh;
      documentRef.addEventListener("selectionchange", refresh, true);
      const Observer = view.MutationObserver;
      if (typeof Observer === "function") {
        record.observer = new Observer(records => {
          if (records.some(item => item.target !== element || item.type !== "attributes" ||
              !["style", "class"].includes(item.attributeName))) refresh();
        });
        record.observer.observe(element, { subtree: true, childList: true, characterData: true, attributes: true,
          attributeFilter: ["class", "style", "src", "srcset", "poster", "width", "height", "value", "checked",
            "selected", "disabled", "placeholder", "type", "open", "aria-checked", "aria-pressed"] });
      }
      if (typeof view.ResizeObserver === "function") {
        record.resizeObserver = new view.ResizeObserver(refresh);
        record.resizeObserver.observe(element);
      }
      baseStats.rasterizedNodes++;
      baseStats.rasterBytes += captured.blob.size;
      baseStats.rasterPixels += captured.pixels;
      baseStats.rasterSavingsBytes += savings;
      const animated = element.getAnimations?.({ subtree: true })?.some(animation => animation.playState === "running");
      const playingVideo = [...(element.querySelectorAll?.("video") || [])].some(video => !video.paused && !video.ended);
      const hasCanvas = Boolean(element.querySelector?.("canvas"));
      const animatedSvg = Boolean(element.querySelector?.("svg animate,svg animateTransform,svg set"));
      if (animated || playingVideo || hasCanvas || animatedSvg) scheduleSurfaceRefresh(record, 100);
    } catch (error) {
      disposeRecord(record);
      // Unsupported drawing features or a tainted media source leave the live
      // semantic DOM renderer as the exact, accessible fallback.
      record.error = String(error?.stack || error?.message || error);
      baseStats.rasterFailures++;
      if (baseStats.rasterErrors.length < 3) baseStats.rasterErrors.push(record.error);
    }
  }
  return Object.freeze(baseStats);
}

export function disposeRasterizedRenderSurfaces(mount) {
  if (!mount) return 0;
  let disposed = 0;
  const elements = [
    ...(liveSurfaces.has(mount) ? [mount] : []),
    ...(Array.from(mount.querySelectorAll?.("[data-render-node-path]") || []).filter(element => liveSurfaces.has(element)))
  ];
  for (const element of elements) {
    const record = liveSurfaces.get(element);
    if (!record) continue;
    disposeRecord(record);
    disposed++;
  }
  return disposed;
}

export const RENDER_RASTERIZATION_DEFAULTS = Object.freeze({
  minSemanticBytes: MIN_SEMANTIC_BYTES,
  minDomElements: MIN_DOM_ELEMENTS,
  minSavingsRatio: MIN_SAVINGS_RATIO,
  maxCapturePixels: MAX_CAPTURE_PIXELS,
  maxTotalCapturePixels: MAX_TOTAL_CAPTURE_PIXELS,
  maxCaptureElements: MAX_CAPTURE_ELEMENTS,
  maxTextCharacters: MAX_CAPTURE_TEXT_CHARACTERS
});
