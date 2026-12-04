import { div, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";

/** @typedef {Record<string, string>} Theme */
/** @typedef {string | import("gpui-kit").Element} Content */
/** @typedef {(event: import("gpui-kit").ClickEvent, cx: import("gpui-kit").Context) => void} Action */
/** @typedef {{variant?: "primary" | "secondary" | "ghost" | "danger", disabled?: boolean, compact?: boolean, selected?: boolean}} ButtonOptions */

// Shared native components. Consumers compose content and layout; visual roles
// and interaction treatment live here and follow the current Herdr theme. The
// look is the stock sidebar's: borderless rounded rows, dim labels, icon
// buttons and fills instead of outlines.
export const metrics = { gutter: 8, inset: 16, gap: 8, control: 26, field: 30, row: 30, tree: 24, item: 48 };
const clear = "#00000000";
// The avatar hues the stock spaces list uses, light and dark alike.
const marks = ["#22a99a", "#e3814f", "#5b8def", "#8b7cf6", "#3fae6a", "#d9649a"];
const stock = "mods/workspace-chrome", lucide = "mods/2code/icons";
const icons = /** @type {const} */ ({
  back: `${stock}/chevron-left.svg`, check: `${stock}/check.svg`, close: `${stock}/x.svg`, down: `${stock}/chevron-down.svg`,
  edit: `${stock}/square-pen.svg`, filter: `${lucide}/list-filter.svg`, folder: `${stock}/folder.svg`, branch: `${stock}/branch.svg`,
  plus: `${stock}/plus.svg`, right: `${stock}/chevron-right.svg`, search: `${stock}/search.svg`,
  spinner: `${stock}/spinner.svg`, trash: `${lucide}/trash-2.svg`, undo: `${lucide}/undo.svg`,
  open: `${lucide}/external-link.svg`, commit: `${lucide}/git-commit.svg`,
});

/** @param {Theme} t */
export function syntaxColors(t) {
  return { plain: t.foreground, keyword: t.ansi5, constant: t.ansi3, string: t.ansi2, comment: t.dim,
    number: t.ansi3, function: t.ansi4, type: t.ansi3, property: t.ansi6, operator: t.ansi6, punctuation: t.muted, heading: t.ansi4 };
}
const types = /** @type {const} */ ({
  body: [13, "foreground"], muted: [13, "muted"], meta: [11.5, "dim"],
  label: [11.5, "dim"], title: [13, "foreground"], detail: [15, "foreground"],
});

/** @param {string} content @param {Theme} t @param {keyof typeof types} role */
export function text(content, t, role = "body") {
  const [size, color] = types[role];
  return div().font_normal().text_size(size).text_color(t[color]).line_height(`${Math.round(size) + 6}px`)
    .when(["label", "title", "detail"].includes(role), el => el.font_medium()).child(content);
}

// Inherits its color from the element it sits in, as the stock icons do.
/** @param {keyof typeof icons} name @param {number} size */
export function icon(name, size = 14) {
  const glyph = svg(icons[name]).size(size).flex_none();
  return name === "spinner" ? glyph.spin(900) : glyph;
}

/** @param {string} id @param {Content} content @param {Action} action @param {Theme} t @param {ButtonOptions} options */
export function button(id, content, action, t, { variant = "secondary", disabled = false, compact = false, selected = false } = {}) {
  const primary = variant === "primary", filled = variant === "secondary";
  const fill = primary && !disabled ? t.solid : selected ? t.selected : filled ? t.raised : clear;
  const ink = disabled ? t.dim : primary ? t.solid_foreground : variant === "danger" ? t.ansi1 : filled || selected ? t.foreground : t.muted;
  return Button.new(id).h_flex().h(compact ? 22 : metrics.control).px(compact ? 6 : 10).gap(6).flex_none().items_center().justify_center()
    .rounded(6).border_1().border_color(clear)
    .bg(fill).text_size(12).font_medium().text_color(ink).disabled(disabled).selected(selected)
    .focus(el => el.border_color(t.accent))
    .when(!disabled, el => el.cursor_default().hover(s => primary ? s.opacity(0.9) : s.bg(t.hover).text_color(variant === "danger" ? t.ansi1 : t.foreground))
      .active(s => s.opacity(0.75)).on_click(action))
    .child(content);
}

/** @param {string} id @param {Content} content @param {string} label @param {Action} action @param {Theme} t @param {ButtonOptions} options */
export function iconButton(id, content, label, action, t, options = {}) {
  return button(id, content, action, t, { variant: "ghost", ...options })
    .w(options.compact ? 22 : metrics.control).px(0).accessibility_label(label).tooltip(label)
    .when(!options.disabled && !options.selected && options.variant !== "danger", el => el.text_color(t.dim));
}

/** @param {string} id @param {Content} content @param {boolean} selected @param {Action} action @param {Theme} t */
export function tab(id, content, selected, action, t) {
  // The host's Tab is pointer-only; Button supplies native keyboard activation.
  return Button.new(id).h_flex().h(24).px(8).gap(6).flex_none().items_center().justify_center()
    .rounded(6).bg(selected ? t.raised : clear)
    .text_size(11.5).font_medium().text_color(selected ? t.foreground : t.dim)
    .border_1().border_color(clear).role("tab").selected(selected)
    .cursor_default().hover(el => el.text_color(t.foreground)).active(el => el.opacity(0.75)).focus(el => el.border_color(t.accent)).on_click(action)
    .child(content);
}

/** @param {Theme} t @param {{height?: number}} options */
export function field(t, { height = metrics.field } = {}) {
  return h_flex().h(height).px(10).gap(8).items_center().rounded(8).border_1().border_color(clear)
    .bg(t.raised).font_normal().text_size(13).text_color(t.foreground).focus(el => el.border_color(t.accent));
}

/** @param {string} content @param {Theme} t @param {string} color */
export function pill(content, t, color = t.muted) {
  return h_flex().h(18).px(6).flex_none().items_center().rounded(5).bg(color + "26")
    .text_size(10.5).font_semibold().text_color(color).child(content);
}

// A lettered square in a hue fixed by the name, as spaces have.
/** @param {string} name */
export function avatar(name) {
  const hue = [...name].reduce((sum, character) => sum + character.codePointAt(0), 0) % marks.length;
  return h_flex().size(18).flex_none().rounded(5).bg(marks[hue]).items_center().justify_center()
    .text_size(10.5).font_bold().text_color("#ffffff").child([...name][0]?.toUpperCase() ?? "?");
}

/** @param {boolean} selected @param {Theme} t */
export function selectionMark(selected, t) {
  return h_flex().size(14).flex_none().items_center().justify_center().rounded(4).bg(selected ? t.solid : t.raised)
    .text_color(t.solid_foreground).when(selected, el => el.child(icon("check", 10)));
}

// A list row. Tree rows (metrics.tree) are the file list's; taller ones the sidebar's.
/** @param {Theme} t @param {{selected?: boolean, height?: number}} options */
export function row(t, { selected = false, height = metrics.row } = {}) {
  const tree = height < 28;
  return h_flex().h(height).px(8).gap(tree ? 5 : 9).items_center().flex_none().rounded(tree ? 4 : 8)
    .bg(selected ? t.selected : clear).font_normal().text_size(13).text_color(t.foreground).cursor_default()
    .when(!selected, el => el.hover(s => s.bg(t.hover)));
}

/** @param {Theme} t */
export function surface(t) {
  return v_flex().min_h(0).overflow_hidden().bg(t.background);
}

// Raised content set apart by its fill, not an outline.
/** @param {Theme} t */
export function card(t) {
  return v_flex().flex_none().p(12).gap(10).rounded(8).bg(t.raised);
}

/** @param {string} id @param {Theme} t */
export function panel(id, t) {
  return v_flex().id(id).size_full().min_h(0).overflow_hidden().bg(t.background)
    .font_normal().text_color(t.foreground).text_size(13);
}

/** @param {Theme} t */
export function toolbar(t) {
  return h_flex().flex_none().px(metrics.inset).py(8).gap(metrics.gap).items_center();
}

// A panel's or section's top line: a dim label, then its controls.
/** @param {Theme} t */
export function header(t) {
  return h_flex().h(36).flex_none().pl(metrics.inset).pr(10).gap(2).items_center().text_size(11.5).text_color(t.dim);
}

/** @param {string} content @param {Theme} t @param {{error?: boolean}} options */
export function message(content, t, { error = false } = {}) {
  return div().font_normal().px(metrics.inset).py(8).text_size(12).line_height("18px").child(content).text_color(error ? t.ansi1 : t.dim);
}

/** @param {Theme} t @param {number} lines */
export function skeleton(t, lines = 3) {
  return v_flex().w_full().min_w(0).flex_none().px(metrics.inset).py(8).gap(10)
    .children(Array.from({ length: lines }, (_, i) => div().h(12).w(`${[72, 94, 58][i % 3]}%`).rounded(4).bg(t.raised)
      .loop("opacity", { from: 0.4, to: 1, period: 1200 })));
}
