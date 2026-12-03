const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Measure the world-space bounds of a nested graph using rendered node sizes. */
export function measureNestedGraphBounds(nodes, measureNode = () => ({ width: 280, height: 180 })) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return { left: 0, top: 0, width: 360, height: 220 };
  }
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const node of nodes) {
    const x = Number(node.x) || 0;
    const y = Number(node.y) || 0;
    const size = measureNode(node) || {};
    const width = Math.max(1, Number(size.width) || 280);
    const height = Math.max(1, Number(size.height) || 180);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  return {
    left,
    top,
    width: Math.max(360, right - left + 48),
    height: Math.max(220, bottom - top + 48)
  };
}

/**
 * Place a screen-sized nested editor overlay relative to its owner in graph
 * world coordinates. Its inverseZoom keeps it legible while the anchor follows
 * the parent camera.
 */
export function placeNestedField({
  anchorRect,
  triggerRect,
  boundaryRect,
  contentBounds,
  zoom = 1,
  gap = 8,
  padding = 8,
  maxWidth = 960,
  maxHeight = 680
}) {
  const scale = Math.max(0.0001, Number(zoom) || 1);
  const widthLimit = Math.max(220, Math.min(maxWidth, boundaryRect.width * 0.88));
  const heightLimit = Math.max(160, Math.min(maxHeight, boundaryRect.height * 0.88));
  const width = Math.min(Math.max(360, contentBounds.width + 20), widthLimit);
  const height = Math.min(contentBounds.height + 104, heightLimit);
  const leftScreen = clamp(
    triggerRect.left,
    boundaryRect.left + padding,
    Math.max(boundaryRect.left + padding, boundaryRect.right - width - padding)
  );
  let topScreen = triggerRect.bottom + gap;
  if (topScreen + height > boundaryRect.bottom - padding) {
    topScreen = triggerRect.top - height - gap;
  }
  topScreen = clamp(
    topScreen,
    boundaryRect.top + padding,
    Math.max(boundaryRect.top + padding, boundaryRect.bottom - height - padding)
  );
  return {
    width,
    height,
    left: (leftScreen - anchorRect.left) / scale,
    top: (topScreen - anchorRect.top) / scale,
    inverseZoom: 1 / scale,
    screenLeft: leftScreen,
    screenTop: topScreen
  };
}
