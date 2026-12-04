// Layout lookups shared by the mods that read the personal layout's side panel:
// a "side" column, shown, hidden, and resized as a whole, that holds the panel
// switch and a "panel" stack showing one child at a time.
export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

/** The side panel's state, or null when the layout has no "panel" stack. */
export function sidePanel(root) {
  const stack = find(root, "panel");
  if (!stack) return null;
  const side = find(root, "side") ?? stack;
  // stackHidden: the stack itself is hidden inside the column. Herdr keeps hidden
  // state by id, and layouts before the column hid the stack directly.
  return { hidden: Boolean(side.hidden || stack.hidden), active: stack.active ?? null, px: side.size?.px,
    stackHidden: side !== stack && Boolean(stack.hidden) };
}

export function sidePanelShows(root, id) {
  const panel = sidePanel(root);
  return Boolean(panel) && !panel.hidden && panel.active === id;
}
