import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, Link, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";

import { theme, settings } from "herdr";
import { row as uiRow, icon, metrics, syntaxColors } from "./ui.js";
// Material file icons as the file list shows them; the SVGs load from the 2code mod's folder.
import { fileIcon } from "../mods/2code/lib/fileIcons.js";

// Shared by Git and Mekugi; diff.js supplies prepared source and word spans.
export function diffRow(row, t, wrap = false, interaction = null) {
    const { kind, oldNumber, newNumber, text, height } = row;
    const size = el => wrap ? el.min_h(height) : el.h(height);
    const content = value => div().min_w(0).when(wrap, el => el.whitespace_normal()).child(value);
    if (kind === "file") return size(h_flex().w_full()).flex_none().items_center().px(16).gap(8).bg(t.raised).font_medium()
      .child(content(text).text_size(13).when(wrap, el => el.flex_1()))
      .when(Boolean(row.add), el => el.child(div().text_size(12).text_color(t.ansi2).child(`+${row.add}`)))
      .when(Boolean(row.del), el => el.child(div().text_size(12).text_color(t.ansi1).child(`−${row.del}`)));
    if (kind === "hunk") {
      const canAct = Boolean(interaction?.canAct?.() && row.lines?.length);
      const selected = Boolean(interaction && interaction.selectedHunk?.() === row.hunkIndex);
      const focused = Boolean(interaction?.active?.());
      return h_flex().w_full().min_h(height).flex_none().items_center().px(12).py(3).gap(6)
        .bg(selected ? (focused ? t.selected : t.raised) : t.background)
        .border_t(1).border_color(t.border)
        .when(canAct, el => el.id(`git-hunk-${row.hunkIndex}`)
          .on_mouse_down("left", (_e, cx) => interaction.onSelectHunk?.(row, cx))
          .on_mouse_down("right", (e, cx) => interaction.onHunkContextMenu?.(row, e, cx)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(selected ? t.foreground : t.muted).tooltip(text).child(text));
    }
    if (kind === "meta") return size(content(text).w_full()).flex_none().px(16).text_size(11).text_color(t.muted);
    const change = kind === "+" ? t.ansi2 : kind === "-" ? t.ansi1 : null;
    const colors = syntaxColors(t);
    const canPickLine = Boolean(interaction?.canAct?.() && row.hunk && (kind === "+" || kind === "-"));
    const lineSelected = Boolean(canPickLine && interaction?.selectedLines?.()?.has(row.position));
    const lineCursor = Boolean(interaction?.canAct?.() && interaction?.mode?.() === "line" && interaction?.cursorLine?.() === row.position);
    const hunkSelected = Boolean(interaction?.canAct?.() && interaction?.mode?.() === "hunk" && interaction?.active?.() && row.hunk && interaction.selectedHunk?.() === row.hunk.hunkIndex);
    const rowBg = lineSelected ? t.selected : lineCursor ? t.hover : change ? change + (hunkSelected ? "36" : "24") : null;
    return size(h_flex().w_full()).flex_none().when(wrap, el => el.items_start()).when(!wrap, el => el.items_center())
      .when(Boolean(rowBg), el => el.bg(rowBg))
      .when(Boolean(interaction?.canAct?.() && row.hunk), el => el.id(`git-diff-line-${row.position}`)
        .when(canPickLine, el2 => el2.hover(s => s.bg(lineSelected ? t.selected : t.hover)))
        .on_mouse_down("left", (e, cx) => interaction.onSelectLine?.(row, e, cx))
        .on_mouse_down("right", (e, cx) => interaction.onLineContextMenu?.(row, e, cx)))
      .child(h_flex().w(86).h_full().flex_none().items_center().gap(4).pr(8).border_r(1).border_color(lineSelected || lineCursor ? t.accent : t.border)
        .child(div().w(10).flex_none().text_center().text_size(10).text_color(t.accent).child(lineSelected ? "●" : lineCursor ? "›" : ""))
        .child(div().w(32).flex_none().text_right().text_color(kind === "-" ? t.ansi1 : t.dim).child(oldNumber === undefined ? "" : String(oldNumber)))
        .child(div().w(32).flex_none().text_right().text_color(kind === "+" ? t.ansi2 : t.dim).child(newNumber === undefined ? "" : String(newNumber))))
      .child(div().w(20).flex_none().text_center().text_color(change ?? t.dim).child(change ? kind : ""))
      .child(h_flex().when(wrap, el => el.flex_1().min_w(0).flex_wrap().items_start())
        .when(!wrap, el => el.flex_none().h_full().items_center()).children(row.spans.map(span => div().flex_none().text_color(colors[span.role])
        .when(wrap, el => el.max_w("100%").whitespace_normal().line_height("22px"))
        .when(Boolean(span.changed), el => el.bg(change + "48"))
        .when(span.role === "heading", el => el.font_semibold()).child(span.text))));
  }

export function fileTree(files, collapsed) {
  const root = { name: "/", path: ".", children: new Map(), depth: 0 };
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let node = root, path = file.path.startsWith("/") ? "/" : "";
    for (const part of parts.slice(0, -1)) {
      path = path === "/" ? `/${part}` : path ? `${path}/${part}` : part;
      const key = `d:${part}`;
      if (!node.children.has(key)) node.children.set(key, { name: part, path, children: new Map() });
      node = node.children.get(key);
    }
    node.children.set(`f:${parts.at(-1)}`, { name: parts.at(-1), file });
  }
  const rows = files.length ? [root] : [];
  function visit(node, depth) {
    const entries = [...node.children.values()].sort((a, b) =>
      Number(Boolean(b.children)) - Number(Boolean(a.children)) || a.name.localeCompare(b.name));
    for (const entry of entries) {
      let compact = entry;
      while (compact.children?.size === 1) {
        const child = [...compact.children.values()][0];
        if (!child.children) break;
        compact = { ...child, name: `${compact.name}/${child.name}` };
      }
      rows.push({ ...compact, depth });
      if (compact.children && !collapsed.has(compact.path)) visit(compact, depth + 1);
    }
  }
  if (!collapsed.has(".")) visit(root, 1);
  return rows;
}

// Retained blocks let GPUI measure wrapped content and own link interaction,
// while the outer virtual list supplies native anchor scrolling.
class DiffBlock extends View {
  init(data) { this.data = data; }

  render() {
    const t = theme(), { rows, measure, jump, interaction } = this.data;
    return v_flex().id("diff-block").w_full().flex_none()
      .on_size_change((size, cx) => measure(size.height, cx))
      .children(rows.map(row => {
        if (row.kind === "summary") {
          const total = row.add + row.del;
          const filled = total ? Math.max(1, 64 * total / row.scale) : 0;
          const minimum = Math.min(1, filled / 2);
          const green = total ? Math.min(filled - (row.del ? minimum : 0), Math.max(row.add ? minimum : 0, filled * row.add / total)) : 0;
          return h_flex().w_full().min_h(22).px(16).gap(8).items_center().flex_wrap()
            .child(Link.new(`git-stat-${row.path}`).min_w(0).whitespace_normal().cursor_pointer()
              .hover(el => el.underline()).on_click((_event, cx) => jump(row.path, cx)).child(row.path))
            .child(h_flex().flex_none().gap(8).items_center()
              .child(div().text_color(t.ansi2).child(`+${row.add}`))
              .child(div().text_color(t.ansi1).child(`−${row.del}`))
              .child(h_flex().id(`git-stat-bar-${row.path}`).w(64).h(3).flex_none().bg(t.dim)
                .child(div().w(green).h_full().flex_none().bg(t.ansi2))
                .child(div().w(filled - green).h_full().flex_none().bg(t.ansi1))));
        }
        if (row.kind === "meta" && row.text.startsWith("commit ")) {
          const at = row.text.indexOf(" (");
          return h_flex().w_full().min_h(30).px(16).gap(8).flex_wrap()
            .child(div().min_w(0).whitespace_normal().text_color(t.ansi3).child(at < 0 ? row.text : row.text.slice(0, at)))
            .when(at >= 0, el => el.child(div().min_w(0).whitespace_normal().text_color(t.ansi2).child(row.text.slice(at + 1))));
        }
        return diffRow(row, t, true, interaction);
      }));
  }
}

// Blocks start at the sum of their rows' nominal heights and correct themselves
// once GPUI measures their wrapped content. Replacing the rows keeps the shown
// layout on screen while the replacement's first screen is measured invisibly,
// then swaps in one frame, so a switch never paints clipped or overlapping blocks.
export class WrappedDiff extends View {
  init({ rows, invalidate, id = "git-diff", onRange, scroll, controller, interaction = null }, cx) {
    this.id = id; this.invalidate = invalidate; this.anchor = null;
    this.scroll = scroll ?? VirtualListScrollHandle.new();
    this.next = null; this.viewport = 0; this.range = null;
    this.view = this.layout({ rows, onRange, controller, interaction }, cx);
    if (controller?.target) { this.jump(controller.target, cx); delete controller.target; }
  }

  // The shown layout's parts, read by consumers and tests.
  get blocks() { return this.view.blocks; }
  get groups() { return this.view.groups; }
  get heights() { return this.view.heights; }
  get ranges() { return this.view.ranges; }
  get targets() { return this.view.targets; }

  // set_props reaches here while the native viewer is still being created.
  update({ cx, ...props }) { this.replace(props, cx); }

  layout({ rows, onRange, controller, interaction = null }, cx) {
    const layout = { rows, onRange, interaction, blocks: [], groups: [], heights: [], ranges: [], targets: new Map(),
      rowBlocks: new WeakMap(), rowCount: 0, pending: new Set() };
    if (controller) {
      controller.refresh = (cx, changed) => this.refresh(layout, cx, changed);
      controller.notifyVisible = cx => this.notifyVisible(layout, cx);
      controller.jump = (target, cx) => this.jump(target, cx, layout);
      // Replaces the rows without set_props: once the viewer holds a large diff
      // (thousands of rows), the host stops delivering set_props to update.
      // top scrolls to the start when the replacement is shown.
      controller.replace = (props, cx, top = false) => this.replace(props, cx, top);
    }
    this.refresh(layout, cx, [], true);
    return layout;
  }

  notifyVisible(layout, cx) {
    if (layout.discarded) return;
    const start = this.range?.start ?? 0;
    const end = this.range?.end ?? layout.blocks.length;
    for (let i = start; i < Math.min(end, layout.blocks.length); i++) cx.notify(layout.blocks[i]);
    this.invalidate(cx);
  }

  replace({ rows, invalidate = this.invalidate, onRange, scroll = this.scroll, controller, interaction = this.view?.interaction ?? null }, cx, top = false) {
    this.invalidate = invalidate; this.scroll = scroll;
    if (this.next) this.discard(this.next);
    const next = this.next = this.layout({ rows, onRange, controller, interaction }, cx);
    next.top = top;
    // Measure the blocks the swap will show: from the top, or from the first
    // shown block when the scroll position stays.
    if (this.view.blocks.length && this.viewport > 0) {
      const start = top ? 0 : Math.min(this.range?.start ?? 0, next.blocks.length);
      for (let i = start, height = 0; i < next.blocks.length && height < this.viewport * 1.5 && next.pending.size < 40; i++) {
        next.pending.add(i); height += next.heights[i];
      }
    }
    if (next.pending.size) this.invalidate(cx); else this.commit(cx);
  }

  commit(cx) {
    const previous = this.view, next = this.next;
    this.view = next; this.next = null; this.anchor = null; this.range = null;
    if (next.top) this.scroll.scroll_to_item(0);
    this.discard(previous);
    if (next.target !== undefined) { const target = next.target; delete next.target; this.jump(target, cx, next); }
    this.invalidate(cx);
  }

  discard(layout) {
    layout.discarded = true;
    for (const block of layout.blocks) block.release();
  }

  refresh(layout, cx, changed = [], initial = false) {
    if (layout.discarded) return;
    const dirty = new Set();
    for (; layout.rowCount < layout.rows.length; layout.rowCount++) {
      const row = layout.rows[layout.rowCount];
      let group = layout.groups.at(-1);
      if (!group || row.kind === "file" || row.kind === "hunk" || group.at(-1)?.kind === "file" || group.length === 40) {
        const index = layout.blocks.length;
        group = []; layout.groups.push(group); layout.heights.push(0);
        layout.ranges.push({ start: layout.rowCount, end: layout.rowCount });
        layout.blocks.push(cx.new(DiffBlock, { rows: group, interaction: layout.interaction,
          measure: (height, cx) => this.measure(layout, index, height, cx),
          jump: (path, cx) => this.jump(path, cx, layout),
        }));
      } else dirty.add(layout.blocks.length - 1);
      const index = layout.blocks.length - 1;
      if (row.kind === "file") layout.targets.set(row.path, index);
      group.push(row); layout.rowBlocks.set(row, index);
      layout.heights[index] += row.height; layout.ranges[index].end++;
    }
    for (const row of changed) {
      const index = layout.rowBlocks.get(row);
      if (index !== undefined) dirty.add(index);
    }
    if (!initial) {
      for (const index of dirty) cx.notify(layout.blocks[index]);
      this.invalidate(cx);
    }
  }

  measure(layout, index, height, cx) {
    if (layout.discarded || !(height > 0)) return;
    const changed = Math.abs(layout.heights[index] - height) > 0.5;
    layout.heights[index] = height;
    if (layout === this.next) {
      layout.pending.delete(index);
      if (!layout.pending.size) this.commit(cx);
      return;
    }
    if (!changed) return;
    if (this.anchor !== null) this.scroll.scroll_to_item(this.anchor, this.anchorStrategy);
    this.invalidate(cx);
  }

  jump(target, cx, layout = this.view) {
    // A jump into a replacement still being measured lands when it is shown.
    if (layout !== this.view) { if (!layout.discarded) layout.target = target; return; }
    this.anchor = typeof target === "string" ? layout.targets.get(target) : layout.rowBlocks.get(target);
    this.anchorStrategy = typeof target === "string" ? "center" : "top";
    this.scroll.scroll_to_item(this.anchor, this.anchorStrategy); this.invalidate(cx);
  }

  render() {
    const view = this.view, next = this.next;
    return div().id(`${this.id}-viewport`).size_full().relative().font_family(settings().font_family)
      .on_size_change(size => { this.viewport = size.height; })
      .on_scroll_wheel(() => { this.anchor = null; })
      .on_mouse_down("left", () => { this.anchor = null; })
      .child(v_virtual_list(this.id, view.blocks.length, view.heights, i => String(i), range => {
        this.range = range;
        view.onRange?.({ start: view.ranges[range.start]?.start ?? 0, end: view.ranges[range.end - 1]?.end ?? 0 });
        return view.blocks.slice(range.start, range.end).map((block, index) => div().w_full().h(view.heights[range.start + index]).overflow_hidden().child(block));
      }).size_full().track_scroll(this.scroll))
      // Laid out at the list's width but never painted or hit-tested.
      .when(Boolean(next?.pending.size), el => el.child(v_flex().absolute().top(0).left(0).w_full().invisible()
        .children([...next.pending].map(index => div().w_full().flex_none().child(next.blocks[index])))))
      .child(Scrollbar.vertical(this.id).viewport_from_layout().absolute().inset_0());
  }
}


export function fileTreeList({ id, tree, collapsed, selected, onSelect, onSecondaryClick, onRange, scroll }, t) {
    const dark = Boolean(settings().dark);
    const treeKey = row => row.children ? `d:${row.path}` : `f:${row.file.path}`;
    const treeRow = row => {
      const active = row.children ? selected?.kind === "directory" && selected.path === row.path
        : selected?.kind === "file" && selected.path === row.file?.path;
      const marks = row.file && (row.file.index != null || row.file.worktree != null || row.file.untracked);
      // The file list's row: chevron, icon and name, then the counts and the index and worktree states.
      return uiRow(t, { selected: active, height: metrics.tree }).pl(4 + row.depth * 12).pr(6).text_color(active ? t.foreground : t.muted)
        .when(!active, el => el.hover(s => s.bg(t.hover).text_color(t.foreground)))
        .child(row.children ? div().flex_none().text_color(t.dim).child(icon(collapsed.has(row.path) ? "right" : "down", 12)) : div().w(12).flex_none())
        .child(image(fileIcon(row.children ? row.path : row.file.path, Boolean(row.children), !collapsed.has(row.path), dark)).size(15).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(row.path === "." ? "All changes" : row.name))
        .when(Boolean(row.file?.add), el => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${row.file.add}`)))
        .when(Boolean(row.file?.del), el => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${row.file.del}`)))
        .when(Boolean(row.file?.status), el => el.child(div().w(22).flex_none().text_right().text_size(11).font_semibold()
          .text_color(({ A: t.ansi2, D: t.ansi1, UU: t.ansi1, R: t.accent, RM: t.accent })[row.file.status] ?? t.ansi3)
          .child(row.file.status)))
        .when(Boolean(marks), el => el.child(h_flex().w(22).flex_none().justify_end().text_size(11).font_semibold()
          .when(row.file.untracked, el => el.child(div().text_color(t.ansi3).child("??")))
          .when(!row.file.untracked, el => el
            .child(div().w(11).flex_none().text_center().text_color(t.ansi2).child(row.file.index === " " ? "" : row.file.index))
            .child(div().w(11).flex_none().text_center().text_color(t.ansi1).child(row.file.worktree === " " ? "" : row.file.worktree)))));
    };
  return div().relative().size_full()
    .child(v_virtual_list(id, tree.length, metrics.tree, i => treeKey(tree[i]), range => {
      onRange?.(range.end === tree.length);
      return tree.slice(range.start, range.end).map(treeRow);
    }).size_full().when(Boolean(scroll), el => el.track_scroll(scroll)).on_item_click(onSelect)
      .when(Boolean(onSecondaryClick), el => el.on_item_secondary_click(onSecondaryClick)))
    .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0());
}
