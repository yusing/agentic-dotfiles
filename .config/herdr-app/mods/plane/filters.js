import { div } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle, Popup, InputState, Input } from "gpui-base";
import { button, icon, message, skeleton } from "../../lib/ui.js";
import { STATE_GROUPS, PRIORITIES, planeIcon, stateGroupIcon, stateIcon, typeIcon, priorityIcon, labelDot, checkboxMark } from "./visuals.js";

export const FILTER_FIELDS = [
  { key: "state_group", label: "State Group", icon: "state-started" },
  { key: "state", label: "State", icon: "state-started" },
  { key: "type", label: "Type", icon: "layers" },
  { key: "priority", label: "Priority", icon: "priority-high" },
  { key: "label", label: "Label", icon: "tag" },
];

export function filterFieldMeta(key) {
  return FILTER_FIELDS.find(field => field.key === key) ?? { key, label: key, icon: "tag" };
}

export function optionsForField(field, catalog) {
  if (field === "state_group") {
    return STATE_GROUPS.map(group => ({
      value: group.value,
      label: group.label,
      prefix: t => stateGroupIcon(group.value, t, 14),
    }));
  }
  if (field === "priority") {
    return PRIORITIES.map(priority => ({
      value: priority.value,
      label: priority.label,
      prefix: t => priorityIcon(priority.value, t, 14),
    }));
  }
  if (field === "state") {
    const details = catalog?.stateDetails?.length
      ? catalog.stateDetails
      : (catalog?.states ?? []).map(name => ({ name, group: null, color: null }));
    return details.map(state => ({
      value: state.name,
      label: state.name,
      prefix: t => stateIcon(state.name, null, catalog, t, 14),
    }));
  }
  if (field === "type") {
    const details = catalog?.typeDetails?.length
      ? catalog.typeDetails
      : (catalog?.types ?? []).map(name => ({ name, color: null }));
    return details.map(type => ({
      value: type.name,
      label: type.name,
      prefix: t => typeIcon(type.name, null, catalog, t, 14),
    }));
  }
  if (field === "label") {
    const details = catalog?.labelDetails?.length
      ? catalog.labelDetails
      : (catalog?.labels ?? []).map(name => ({ name, color: null }));
    return details.map(label => ({
      value: label.name,
      label: label.name,
      prefix: t => labelDot(label.color, t, 9),
    }));
  }
  return [];
}

export function pillsToFilters(pills = []) {
  const filters = {};
  for (const pill of pills) {
    const values = [...new Set((pill.values ?? []).filter(Boolean))];
    if (!values.length) continue;
    const op = pill.op === "is_not" ? "is_not" : "is";
    filters[pill.field] = op === "is" && values.length === 1 ? values[0] : { op, values };
  }
  return filters;
}

export function filtersToPills(filters = {}) {
  const pills = [];
  for (const [field, clause] of Object.entries(filters ?? {})) {
    if (!clause) continue;
    if (typeof clause === "string") {
      pills.push({ field, op: "is", values: [clause] });
    } else if (Array.isArray(clause) && clause.length) {
      pills.push({ field, op: "is", values: [...clause] });
    } else if (typeof clause === "object" && Array.isArray(clause.values) && clause.values.length) {
      pills.push({ field, op: clause.op === "is_not" ? "is_not" : "is", values: [...clause.values] });
    }
  }
  return pills;
}

// Searchable single- or multi-select dropdown popover modeled after Plane Web.
export class SearchablePicker {
  constructor({ id, options = [], value = null, multiple = false, searchable = true, placeholder = "Search", onChange, onClose }, cx) {
    Object.assign(this, {
      id, options, multiple, searchable, onChange, onClose,
      selected: multiple ? [...(value ?? [])] : (value ?? ""),
      open: false, highlighted: 0,
    });
    this.listFocus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    if (searchable) {
      this.search = InputState.new({ placeholder });
      this.search.on("change", (_e, cx) => {
        this.highlighted = 0;
        this.scroll.scroll_to_item(0);
        cx.notify();
      });
    }
  }

  value() { return this.multiple ? [...this.selected] : this.selected; }

  setValue(value) {
    this.selected = this.multiple ? [...(value ?? [])] : (value ?? "");
  }

  setOptions(options) {
    this.options = options;
    const max = Math.max(0, this.filteredOptions().length - 1);
    if (this.highlighted > max) this.highlighted = max;
  }

  filteredOptions() {
    const query = this.search?.value().trim().toLowerCase() ?? "";
    if (!query) return this.options;
    return this.options.filter(option =>
      option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query));
  }

  setOpen(open, cx) {
    if (this.open === open) return;
    this.open = open;
    if (open) {
      this.search?.set_value("");
      this.highlighted = 0;
      this.scroll.scroll_to_item(0);
      (this.search ?? this.listFocus).focus();
    } else {
      this.onClose?.(cx);
    }
    cx.notify();
  }

  chooseValue(value, cx) {
    if (this.multiple) {
      this.selected = this.selected.includes(value)
        ? this.selected.filter(entry => entry !== value)
        : [...this.selected, value];
      this.onChange?.(this.value(), cx);
      cx.notify();
      return;
    }
    this.selected = value;
    this.open = false;
    this.onChange?.(this.value(), cx);
    this.onClose?.(cx);
    cx.notify();
  }

  removeValue(value, cx) {
    if (!this.multiple || !this.selected.includes(value)) return;
    this.selected = this.selected.filter(entry => entry !== value);
    this.onChange?.(this.value(), cx);
    cx.notify();
  }

  clearValues(cx) {
    if (!this.multiple || !this.selected.length) return;
    this.selected = [];
    this.onChange?.(this.value(), cx);
    cx.notify();
  }

  handleKey(event, cx) {
    if (!this.open) return;
    if (event.key === "escape") {
      cx.stop_propagation();
      this.setOpen(false, cx);
      return;
    }
    const items = this.filteredOptions();
    if (!items.length) return;
    if (event.key === "down" || event.key === "up") {
      cx.stop_propagation();
      const delta = event.key === "down" ? 1 : -1;
      this.highlighted = Math.max(0, Math.min(items.length - 1, this.highlighted + delta));
      this.scroll.scroll_to_item(this.highlighted, "center");
      cx.notify();
      return;
    }
    if (event.key === "enter" || (event.key === "space" && (!this.search || !this.search.value()))) {
      const option = items[this.highlighted];
      if (!option) return;
      cx.stop_propagation();
      this.chooseValue(option.value, cx);
    }
  }

  release() {
    this.search?.release();
    this.listFocus.release();
    this.scroll.release();
  }

  renderPopover(t, { width = 248, emptyText = "No matching options", loading = false, error = null, onRetry = null } = {}) {
    const items = this.filteredOptions();
    const listId = `${this.id}-options-list`;
    const rowHeight = 32;
    return v_flex().id(`${this.id}-popover`).w(width).rounded(8)
      .border_1().border_color(t.border).bg(t.popover).shadow_md()
      .text_size(13).text_color(t.foreground)
      .track_focus(this.listFocus)
      .on_key_down((event, cx) => this.handleKey(event, cx))
      .when(this.open, el => el.on_mouse_down_out((_e, cx) => this.setOpen(false, cx)))
      .when(this.searchable, el => el.child(
        h_flex().h(36).px(10).gap(8).items_center().border_b_1().border_color(t.border)
          .child(div().flex_none().text_color(t.dim).child(icon("search", 13)))
          .child(Input.new(this.search).id(`${this.id}-search`).accessibility_label(`Search ${this.id}`).flex_1())
          .when(Boolean(this.search.value()), el => el.child(
            div().id(`${this.id}-search-clear`).cursor_pointer().text_color(t.dim).hover(s => s.text_color(t.foreground))
              .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.search.set_value(""); this.highlighted = 0; cx.notify(); })
              .child(icon("close", 11))
          ))
      ))
      .when(this.multiple && this.selected.length > 0, el => el.child(
        h_flex().id(`${this.id}-selected-bar`).px(8).py(6).gap(4).flex_wrap().items_center().border_b_1().border_color(t.border)
          .children(this.selected.map(val => {
            const opt = this.options.find(option => option.value === val) ?? { value: val, label: val };
            return h_flex().id(`${this.id}-selected-${val}`).h(20).max_w(140).px(5).gap(4).flex_none().items_center()
              .rounded(4).border_1().border_color(t.border).bg(t.raised)
              .text_size(11.5).text_color(t.foreground)
              .when(Boolean(opt.prefix), s => s.child(opt.prefix(t)))
              .child(div().min_w(0).truncate().child(opt.label))
              .child(div().id(`${this.id}-deselect-${val}`).flex_none().cursor_pointer().text_color(t.dim)
                .hover(s => s.text_color(t.foreground))
                .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.removeValue(val, cx); })
                .child(icon("close", 9)));
          }))
          .when(this.selected.length > 1, s => s.child(
            div().id(`${this.id}-clear-selected`).px(4).cursor_pointer().text_size(11).text_color(t.dim)
              .hover(h => h.text_color(t.foreground))
              .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.clearValues(cx); })
              .child("Clear")
          ))
      ))
      .when(loading && !items.length, el => el.child(skeleton(t, 3).px(10).py(8)))
      .when(Boolean(error), el => el.child(v_flex().p(8).gap(6)
        .child(message(error, t, { error: true }).p(0))
        .when(Boolean(onRetry), el => el.child(h_flex().child(button(`${this.id}-retry`, "Retry", onRetry, t))))))
      .when(!loading && !error && !items.length, el => el.child(
        div().px(10).py(10).text_size(12).text_color(t.dim).child(emptyText)
      ))
      .when(items.length > 0, el => el.child(
        div().relative().p(5)
          .child(v_virtual_list(listId, items.length, rowHeight, index => items[index].value,
            range => items.slice(range.start, range.end).map((option, offset) => {
              const index = range.start + offset;
              const selected = this.multiple ? this.selected.includes(option.value) : option.value === this.selected;
              return h_flex().id(`${this.id}-option-${index}`).h(rowHeight).px(8).gap(8).items_center().rounded(6)
                .bg(index === this.highlighted ? t.hover : "#00000000")
                .hover(s => s.bg(t.hover))
                .cursor_default()
                .when(this.multiple, el => el.child(checkboxMark(selected, t)))
                .when(Boolean(option.prefix), el => el.child(option.prefix(t)))
                .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(option.label))
                .when(!this.multiple && selected, el => el.child(div().flex_none().text_color(t.accent || t.foreground).child(icon("check", 12))));
            })).h(Math.min(256, items.length * rowHeight)).track_scroll(this.scroll)
            .on_item_click((value, cx) => this.chooseValue(value, cx)))
          .child(Scrollbar.vertical(listId).absolute().inset_0())
      ));
  }

  wrap(trigger, t, options = {}) {
    return Popup.new(`${this.id}-popup`, trigger).anchor(options.anchor ?? "bottom_left")
      .when(this.open, el => el.content(this.renderPopover(t, options)));
  }
}

export function renderFilterPill({ idPrefix, pill, picker, options = [], t, loading, error, onRetry, onToggleOp, onOpen, onRemove }) {
  const meta = filterFieldMeta(pill.field);
  const open = Boolean(picker?.open);
  const allOptions = picker?.options?.length ? picker.options : options;
  const selectedOptions = pill.values.map(val => allOptions.find(opt => opt.value === val) ?? { value: val, label: val });
  const valueTrigger = h_flex().id(`${idPrefix}-trigger`).h_full().px(8).gap(6).items_center()
    .cursor_pointer().bg(open ? t.hover : "#00000000").hover(s => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onOpen(!open, cx); })
    .when(selectedOptions.length === 0, el => el.child(div().text_color(t.dim).child("--")))
    .when(selectedOptions.length === 1, el => el
      .when(Boolean(selectedOptions[0].prefix), el => el.child(selectedOptions[0].prefix(t)))
      .child(div().max_w(120).truncate().text_color(t.foreground).child(selectedOptions[0].label)))
    .when(selectedOptions.length > 1, el => el
      .children(selectedOptions.slice(0, 2).map(opt => h_flex().h(18).max_w(84).px(5).gap(4).flex_none().items_center()
        .rounded(4).bg(t.background).border_1().border_color(t.border)
        .when(Boolean(opt.prefix), s => s.child(opt.prefix(t)))
        .child(div().min_w(0).truncate().text_size(11).text_color(t.foreground).child(opt.label))))
      .when(selectedOptions.length > 2, s => s.child(div().flex_none().text_size(11).text_color(t.dim).child(`+${selectedOptions.length - 2}`))));

  return h_flex().id(idPrefix).h(28).flex_none().items_center().rounded(7)
    .border_1().border_color(t.border).bg(t.raised).text_size(12)
    .child(h_flex().h_full().px(8).gap(6).items_center().border_r_1().border_color(t.border).text_color(t.foreground)
      .child(div().flex_none().text_color(t.dim).child(planeIcon(meta.icon, 13)))
      .child(meta.label))
    .child(h_flex().id(`${idPrefix}-op`).h_full().px(7).items_center().border_r_1().border_color(t.border)
      .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Toggle is / is not")
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onToggleOp(cx); })
      .child(pill.op === "is_not" ? "is not" : "is"))
    .child(picker ? picker.wrap(valueTrigger, t, { loading, error, onRetry, emptyText: `No ${meta.label.toLowerCase()} options` }) : valueTrigger)
    .child(h_flex().id(`${idPrefix}-remove`).h_full().w(26).items_center().justify_center()
      .border_l_1().border_color(t.border).rounded_r(6).cursor_pointer()
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`Remove ${meta.label} filter`)
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onRemove(cx); })
      .child(icon("close", 12)));
}
