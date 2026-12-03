export function computeFlow(items, { availableWidth, minItemWidth = 180, gap = 16 } = {}) {
  if (!Array.isArray(items)) throw new TypeError("items must be an array");
  if (!Number.isFinite(availableWidth) || availableWidth < 0) throw new RangeError("availableWidth must be non-negative");
  if (!Number.isFinite(minItemWidth) || minItemWidth <= 0) throw new RangeError("minItemWidth must be positive");
  if (!Number.isFinite(gap) || gap < 0) throw new RangeError("gap must be non-negative");

  const columns = Math.max(1, Math.floor((availableWidth + gap) / (minItemWidth + gap)));
  const itemWidth = columns === 1
    ? availableWidth
    : (availableWidth - gap * (columns - 1)) / columns;

  return items.map((item, index) => ({
    item,
    index,
    row: Math.floor(index / columns),
    column: index % columns,
    x: (index % columns) * (itemWidth + gap),
    y: Math.floor(index / columns) * (minItemWidth + gap),
    width: itemWidth,
    minHeight: minItemWidth
  }));
}

export function createNestedFlowModel(tree, options = {}) {
  if (!tree || typeof tree !== "object" || !Array.isArray(tree.children)) {
    throw new TypeError("flow node must contain children");
  }
  return {
    id: String(tree.id ?? "root"),
    layout: computeFlow(tree.children, options),
    children: tree.children
      .filter(child => child && Array.isArray(child.children))
      .map(child => createNestedFlowModel(child, options))
  };
}
