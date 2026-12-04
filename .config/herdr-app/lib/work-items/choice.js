import { div } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle, Select, Combobox, Popup, InputState, Input } from "gpui-base";
import { field, icon, metrics, row, selectionMark } from "../ui.js";

// A native selection control with script-owned options, highlighting and focus.
// Editable relationships also accept an exact identifier beyond the suggestions.
export class Choice {
  constructor({ id, label, options = [], value = "", multiple = false, onSearch, onChange }, cx) {
    Object.assign(this, { id, label, options, selected: value, multiple, onSearch, onChange, open: false, highlighted: 0 });
    this.triggerFocus = cx.focus_handle(); this.listFocus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    if (onSearch) {
      this.input = InputState.new({ value, placeholder: "Search by title or enter an item identifier" });
      this.input.on("change", (_e, cx) => { this.open = true; this.highlighted = 0; this.onSearch(this.input.value(), cx); cx.notify(); });
    }
  }

  value() { return this.input ? this.input.value().trim() : this.selected; }

  setOptions(options) {
    this.options = options;
    this.highlighted = this.input ? options.findIndex(option => option.value === this.value()) : 0;
  }

  setOpen(open, cx, restoreFocus = true) {
    this.open = open;
    this.typed = null;
    const index = this.options.findIndex(option => this.multiple ? this.selected.includes(option.value) : option.value === this.value());
    this.highlighted = this.input ? index : Math.max(0, index);
    if (open) {
      (this.input ?? this.listFocus).focus();
      if (this.highlighted >= 0) this.scroll.scroll_to_item(this.highlighted, "center");
    } else if (restoreFocus) (this.input ?? this.triggerFocus).focus();
    cx.notify();
  }

  choose(index, cx) {
    const option = this.options[index];
    if (!option) { this.open = false; (this.input ?? this.triggerFocus).focus(); cx.notify(); return; }
    if (this.multiple) {
      this.selected = this.selected.includes(option.value) ? this.selected.filter(value => value !== option.value) : [...this.selected, option.value];
      this.listFocus.focus();
    } else {
      this.selected = option.value;
      if (this.input) this.input.set_value(option.value);
      this.open = false; (this.input ?? this.triggerFocus).focus();
    }
    this.onChange?.(this.value(), cx); cx.notify();
  }

  removeValue(value, cx) {
    if (!this.multiple || !this.selected.includes(value)) return;
    this.selected = this.selected.filter(item => item !== value);
    this.onChange?.(this.value(), cx);
    cx.notify();
  }

  clearValues(cx) {
    if (!this.multiple || !this.selected.length) return;
    this.selected = [];
    this.onChange?.(this.value(), cx);
    cx.notify();
  }

  release() { this.input?.release(); this.triggerFocus.release(); this.listFocus.release(); this.scroll.release(); }

  // `fill` replaces the field's own when it sits on a raised surface.
  render(t, fill = t.raised) {
    const open = this.open;
    const selectedOption = !this.multiple ? this.options.find(option => option.value === this.selected) : null;
    const current = !this.multiple ? selectedOption?.label : "";
    const trigger = (this.multiple
      ? h_flex().min_h(metrics.field).px(8).py(4).gap(6).items_center().rounded(8).border_1()
        .border_color(open ? t.accent : "#00000000").bg(fill).font_normal().text_size(13).text_color(t.foreground)
        .focus(el => el.border_color(t.accent))
      : field(t).bg(fill))
      .id(`${this.id}-trigger`).w_full().track_focus(this.triggerFocus).tab_index(0)
      .when(!this.input, el => el.cursor_pointer())
      // Outside dismissal runs in capture, before this press toggles the trigger.
      .on_mouse_down("left", (_e, cx) => this.setOpen(this.input ? true : !open, cx))
      .child(this.input ? Input.new(this.input).flex_1().accessibility_label(this.label)
        : this.multiple ? h_flex().flex_1().min_w(0).flex_wrap().gap(5).items_center()
          .children(this.selected.map(val => {
            const opt = this.options.find(option => option.value === val) ?? { value: val, label: val };
            return h_flex().id(`${this.id}-chip-${val}`).h(22).max_w(180).px(6).gap(4).flex_none().items_center()
              .rounded(5).border_1().border_color(t.border).bg(t.background)
              .text_size(12).text_color(t.foreground)
              .when(Boolean(opt.prefix), el => el.child(opt.prefix(t)))
              .child(div().min_w(0).truncate().child(opt.label))
              .child(div().id(`${this.id}-remove-${val}`).flex_none().cursor_pointer().text_color(t.dim)
                .hover(s => s.text_color(t.foreground))
                .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.removeValue(val, cx); })
                .child(icon("close", 10)));
          }))
          .child(h_flex().h(22).px(this.selected.length ? 5 : 2).gap(4).flex_none().items_center().rounded(5)
            .text_size(12).text_color(t.dim)
            .child(icon("plus", 11))
            .child(this.selected.length ? "Add" : "Add labels"))
        : selectedOption?.prefix ? h_flex().flex_1().min_w(0).gap(6).items_center().child(selectedOption.prefix(t)).child(div().flex_1().min_w(0).truncate().child(current))
          : div().flex_1().min_w(0).truncate().child(current || "Choose…"))
      .child(div().id(`${this.id}-toggle`).flex_none().cursor_pointer().text_color(t.dim).hover(el => el.text_color(t.foreground))
        .child(icon(this.multiple ? "plus" : "down", 12))
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.setOpen(!open, cx); }));
    const navigate = (event, cx) => {
      if (event.key === "tab") {
        if (this.open) this.setOpen(false, cx, !this.input);
        return;
      }
      if (event.key === "space" && !this.input) {
        cx.stop_propagation();
        if (this.open) this.choose(this.highlighted, cx);
        else this.setOpen(true, cx);
        return;
      }
      if (this.input && ["home", "end"].includes(event.key)) return;
      if (!["up", "down", "home", "end"].includes(event.key)) {
        if (this.input || !event.key_char || event.modifiers?.control || event.modifiers?.alt || event.modifiers?.platform) return;
        cx.stop_propagation();
        if (!this.open && this.multiple) this.setOpen(true, cx);
        const now = Date.now(), character = event.key_char.toLowerCase();
        const previous = this.typed && now - this.typed.at < 750 ? this.typed.text : "";
        const prefix = previous === character ? character : previous + character;
        this.typed = { text: prefix, at: now };
        const start = this.open ? this.highlighted : this.options.findIndex(option => option.value === this.selected);
        const first = Math.max(0, start + (prefix === character ? 1 : 0));
        const offset = this.options.findIndex((_, step) => this.options[(first + step) % this.options.length].label.toLowerCase().startsWith(prefix));
        if (offset < 0) return;
        const index = (first + offset) % this.options.length;
        if (!this.open && !this.multiple) { this.choose(index, cx); return; }
        this.highlighted = index; this.scroll.scroll_to_item(index, "center"); cx.notify(); return;
      }
      cx.stop_propagation();
      this.typed = null;
      if (!this.open) this.setOpen(true, cx);
      const last = Math.max(0, this.options.length - 1);
      this.highlighted = event.key === "home" ? 0 : event.key === "end" ? last
        : Math.max(0, Math.min(last, this.highlighted + (event.key === "down" ? 1 : -1)));
      this.scroll.scroll_to_item(this.highlighted, "center");
      cx.notify();
    };
    const listId = `${this.id}-options-list`;
    const list = v_flex().id(`${this.id}-options`).relative().w(320).p(5)
      .rounded(8).border_1().border_color(t.border).bg(t.popover).text_size(13).text_color(t.foreground)
      .role("list_box").track_focus(this.listFocus)
      .when(this.open, el => el.on_mouse_down_out((_event, cx) => this.setOpen(false, cx, this.listFocus.is_focused())))
      .when(!this.options.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.input ? "Enter an exact item identifier" : "No options")))
      .when(this.options.length > 0, el => el.child(v_virtual_list(listId, this.options.length, metrics.row, index => this.options[index].value,
        range => this.options.slice(range.start, range.end).map((option, offset) => {
          const index = range.start + offset;
          const selected = this.multiple ? this.selected.includes(option.value) : option.value === this.value();
          return row(t, { selected: index === this.highlighted }).id(`${this.id}-option-${index}`).truncate().role("list_box_option").aria_selected(selected)
            .when(index === this.highlighted, el => el.aria_active_descendant())
            .when(this.multiple, el => el.child(selectionMark(selected, t)))
            .when(Boolean(option.prefix), el => el.child(option.prefix(t)))
            .child(option.label);
        })).h(Math.min(224, this.options.length * metrics.row)).track_scroll(this.scroll)
        .on_item_click((value, cx) => this.choose(this.options.findIndex(option => option.value === value), cx)))
        .child(Scrollbar.vertical(listId).absolute().inset_0()));
    return div().id(`${this.id}-keyboard`).w_full().on_key_down(navigate)
      .child((this.input ? Combobox : Select).new(this.id).when(!this.input, el => el.accessibility_label(this.label))
      // Script-owned focus also covers the editable input. A second native
      // content handle would refocus the hidden list after Enter confirms it.
      .open(this.open).track_focus(this.triggerFocus)
      .on_open_change((open, cx) => this.setOpen(open, cx))
      .on_confirm((_e, cx) => this.choose(this.highlighted, cx))
      .child(Popup.new(`${this.id}-popup`, trigger).when(this.open, el => el.content(list))));
  }
}
