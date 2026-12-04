import { div } from "gpui-kit";
import { h_flex, v_flex, Input, Textarea } from "gpui-base";
import { button as uiButton, iconButton, icon, text as uiText, field, metrics, selectionMark } from "./ui.js";

const SHORTCUT_GROUPS = [
  ["Navigation", [
    ["1 / 2 / 3 / 4", "Jump to Files, Branches, Commits, Diff"],
    ["[ / ]", "Switch tabs in active section"],
    ["j / k / ↑ / ↓", "Move selection up or down"],
    ["h / l / ← / →", "Collapse/expand folder or enter/leave Diff"],
    ["/", "Filter active section"],
    ["?", "Toggle shortcuts help"],
  ]],
  ["Files & Diff", [
    ["Space", "Stage or unstage file, hunk, or lines"],
    ["a", "Stage or unstage all files"],
    ["d", "Discard changes or clean untracked"],
    ["v", "Toggle Hunk / Line mode in Diff"],
    ["Shift+j / k", "Extend line range in Line mode"],
    ["n / N", "Next or previous hunk"],
  ]],
  ["Branches & Sync", [
    ["p / P / F", "Pull / Push / Force push (with lease)"],
    ["f", "Fetch all (or Fixup in Commits)"],
    ["n / R / d", "Create / Rename / Delete branch"],
    ["M / r / u", "Merge / Rebase / Set upstream"],
    ["Enter / Space", "Checkout branch or open worktree"],
  ]],
  ["Commits", [
    ["c / C", "Focus commit message / with body"],
    ["A", "Toggle Amend mode"],
    ["Drag / Ctrl+j/k", "Reorder commits on current branch"],
    ["r / f / s / d", "Reword / Fixup / Squash / Drop"],
    ["g / t / v", "Reset / Revert / Cherry-pick"],
  ]],
];

export function renderModal(modal, inputs, t, { onClose, onConfirm, onToggleOption, onSelectChoice }) {
  if (!modal) return null;
  if (modal.kind === "help") {
    return div().id("git-modal-backdrop").absolute().inset_0().bg("#00000066").flex().items_center().justify_center().p(16)
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onClose(cx); })
      .child(v_flex().id("git-modal-help").w(540).max_w("100%").max_h("90%").rounded(10).border_1().border_color(t.border).bg(t.popover).overflow_hidden()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(h_flex().h(38).px(14).items_center().border_b(1).border_color(t.border)
          .child(uiText("Keyboard shortcuts", t, "title").flex_1())
          .child(iconButton("git-help-close", icon("close", 13), "Close", (_e, cx) => onClose(cx), t, { compact: true })))
        .child(v_flex().p(14).gap(12).overflow_y_scrollbar()
          .children(SHORTCUT_GROUPS.map(([group, items]) => v_flex().gap(4)
            .child(uiText(group, t, "label"))
            .children(items.map(([keys, desc]) => h_flex().gap(12).items_center().py(2)
              .child(div().w(120).flex_none().text_size(11.5).text_color(t.foreground).child(keys))
              .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(desc))))))));
  }

  return div().id("git-modal-backdrop").absolute().inset_0().bg("#00000066").flex().items_center().justify_center().p(16)
    .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onClose(cx); })
    .child(v_flex().id("git-modal").w(420).max_w("100%").rounded(10).border_1().border_color(t.border).bg(t.popover).p(14).gap(10)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().items_center().gap(8)
        .child(uiText(modal.title, t, "title").flex_1().min_w(0).truncate())
        .child(iconButton("git-modal-close", icon("close", 13), "Cancel", (_e, cx) => onClose(cx), t, { compact: true })))
      .when(Boolean(modal.description), el => el.child(div().text_size(12).line_height("18px").text_color(t.muted).whitespace_normal().child(modal.description)))
      .when(Boolean(modal.inputLabel), el => el.child(v_flex().gap(4)
        .child(uiText(modal.inputLabel, t, "label"))
        .child(field(t).id("git-modal-input").w_full().child(Input.new(inputs.primary).flex_1().h_full().accessibility_label(modal.inputLabel)))))
      .when(Boolean(modal.secondLabel), el => el.child(v_flex().gap(4)
        .child(uiText(modal.secondLabel, t, "label"))
        .child(field(t).id("git-modal-second").w_full().child(Input.new(inputs.secondary).flex_1().h_full().accessibility_label(modal.secondLabel)))))
      .when(Boolean(modal.bodyLabel), el => el.child(v_flex().gap(4)
        .child(uiText(modal.bodyLabel, t, "label"))
        .child(field(t, { height: 92 }).id("git-modal-body").w_full().py(6).items_start()
          .child(Textarea.new(inputs.body).flex_1().size_full().accessibility_label(modal.bodyLabel)))))
      .when(Boolean(modal.choices?.length), el => el.child(v_flex().gap(4)
        .children(modal.choices.map(choice => h_flex().id(`git-modal-choice-${choice.value}`).px(8).py(6).gap(8).items_center().rounded(6)
          .bg(modal.choice === choice.value ? t.selected : t.raised).cursor_default()
          .hover(s => s.bg(modal.choice === choice.value ? t.selected : t.hover))
          .on_click((_e, cx) => onSelectChoice(choice.value, cx))
          .child(selectionMark(modal.choice === choice.value, t))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().text_size(12).font_medium().text_color(choice.danger ? t.ansi1 : t.foreground).child(choice.label))
            .when(Boolean(choice.detail), d => d.child(div().text_size(11).text_color(t.dim).child(choice.detail))))))))
      .when(Boolean(modal.checkboxLabel), el => el.child(h_flex().id("git-modal-checkbox").gap(8).items_center().py(2).cursor_default()
        .on_click((_e, cx) => onToggleOption(cx))
        .child(selectionMark(Boolean(modal.checked), t))
        .child(div().text_size(12).text_color(t.foreground).child(modal.checkboxLabel))))
      .when(Boolean(modal.error), el => el.child(div().text_size(11.5).text_color(t.ansi1).child(modal.error)))
      .child(h_flex().justify_end().gap(8).pt(4)
        .child(uiButton("git-modal-cancel", "Cancel", (_e, cx) => onClose(cx), t, { variant: "secondary" }))
        .child(uiButton("git-modal-confirm", modal.confirmLabel || "Confirm", (_e, cx) => onConfirm(cx), t,
          { variant: modal.danger ? "danger" : "primary" }))));
}

export function renderContextMenu(menu, t, onClose) {
  if (!menu?.items?.length) return null;
  const menuWidth = 204;
  const menuHeight = menu.items.reduce((sum, item) => sum + (item.separator ? 7 : 27), 10);
  const maxX = menu.maxX ?? 600, maxY = menu.maxY ?? 600;
  const left = Math.max(4, Math.min(menu.x ?? 24, maxX - menuWidth - 4));
  const top = Math.max(4, Math.min((menu.y ?? 24) + 2, maxY - menuHeight - 4));
  return div().id("git-context-backdrop").absolute().inset_0()
    .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onClose(cx); })
    .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); onClose(cx); })
    .child(v_flex().id("git-context-menu").absolute().left(left).top(top).w(menuWidth).p(4).gap(1)
      .rounded(8).border_1().border_color(t.border).bg(t.popover)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .children(menu.items.map((item, idx) => item.separator
        ? div().h(1).my(3).mx(6).bg(t.border)
        : h_flex().id(`git-ctx-${idx}`).h(26).px(8).gap(8).items_center().rounded(5).cursor_default()
          .text_size(12).text_color(item.disabled ? t.dim : item.danger ? t.ansi1 : t.foreground)
          .when(!item.disabled, el => el.hover(s => s.bg(t.hover)).on_click((_e, cx) => {
            cx.stop_propagation();
            onClose(cx);
            item.action(cx);
          }))
          .child(div().flex_1().min_w(0).truncate().child(item.label))
          .when(Boolean(item.shortcut), el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(item.shortcut))))));
}
