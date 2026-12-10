import { div } from "gpui-kit";
import { settings } from "herdr";
import { h_flex, v_flex, TextView, Scrollbar, v_virtual_list, Textarea } from "gpui-base";
import { avatar, button, card, field, icon, iconButton, message, metrics, skeleton, text } from "../../lib/ui.js";
import {
  GROUP_OPTIONS, ORDER_OPTIONS, checkboxMark, chip, labelColorFor, labelDot,
  formatPriority, normalizePriority, planeIcon, priorityColor, priorityIcon, priorityLabel, priorityTone, relativeTime, resolvedType, stateIcon, typeIcon,
} from "./visuals.js";

const ROW_HEIGHT = 54;
const GROUP_ROW_HEIGHT = 36;
const CARD_SLOT_HEIGHT = 114;

function typeChip(name, item, catalog, t) {
  return h_flex().h(18).max_w(96).px(5).gap(4).flex_none().items_center().rounded(4)
    .bg(t.raised).border_1().border_color(t.border)
    .child(typeIcon(name, item, catalog, t, 11))
    .child(div().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(name));
}

function labelChip(name, item, catalog, t) {
  const color = labelColorFor(name, item, catalog, t);
  return h_flex().h(18).max_w(84).px(5).gap(4).flex_none().items_center().rounded(4)
    .bg(t.raised).border_1().border_color(t.border)
    .child(labelDot(color, t, 6))
    .child(div().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(name));
}

export function renderListRow(id, item, catalog, t) {
  const priority = normalizePriority(item.priority) > 0 ? formatPriority(item.priority) : null;
  const tone = priority ? priorityTone(priority) : "none";
  const type = resolvedType(item, catalog);
  const labels = item.labels ?? [];
  const updated = relativeTime(item.updated_at);
  return v_flex().id(`${id}-${item.identifier}`).h(ROW_HEIGHT).px(10).justify_center().gap(3)
    .rounded(8).cursor_default().hover(s => s.bg(t.hover))
    .child(h_flex().min_w(0).gap(7).items_center()
      .child(stateIcon(item.state, item, catalog, t, 14))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(item.reference ?? item.identifier))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(item.title))
      .when(Boolean(priority), el => el.child(priorityIcon(priority, t, 13))))
    .child(h_flex().min_w(0).pl(21).gap(6).items_center().overflow_hidden()
      .when(Boolean(item.state), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(item.state)))
      .when(Boolean(type), el => el.child(typeChip(type, item, catalog, t)))
      .when(Boolean(priority), el => el.child(div().flex_none().text_size(11)
        .text_color(tone === "urgent" || tone === "high" ? priorityColor(priority, t) : t.dim)
        .child(priorityLabel(priority))))
      .when(labels.length > 0, el => el.child(h_flex().min_w(0).flex_shrink(1).gap(4).items_center().overflow_hidden()
        .children(labels.slice(0, 2).map(label => labelChip(label, item, catalog, t)))
        .when(labels.length > 2, s => s.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`+${labels.length - 2}`)))))
      .when(Boolean(item.parent), el => el.child(h_flex().flex_none().gap(3).items_center().text_size(10.5).text_color(t.dim)
        .child(planeIcon("layers", 11)).child(item.parent)))
      .child(div().flex_1().min_w(0))
      .when(Boolean(updated), el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(updated))));
}

function renderGroupRow(id, entry, t) {
  const { group, collapsed } = entry;
  return h_flex().id(`${id}-group-${group.key}`).h(GROUP_ROW_HEIGHT).px(8).gap(7).items_center()
    .rounded(6).cursor_default().hover(s => s.bg(t.hover))
    .child(div().flex_none().text_color(t.dim).child(icon(collapsed ? "right" : "down", 12)))
    .when(Boolean(group.prefix), el => el.child(group.prefix(t)))
    .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(group.label))
    .child(h_flex().h(18).px(6).flex_none().items_center().rounded(9).bg(t.raised)
      .text_size(11).text_color(t.dim).child(String(group.items.length)));
}

export function renderListView({ id, data, items, groups, groupBy, catalog, scroll, t, onOpen, onToggleGroup }) {
  const listId = `${id}-items`;
  if (groupBy === "none") {
    return div().relative().flex_1().min_h(0).px(metrics.gutter)
      .child(v_virtual_list(listId, items.length, ROW_HEIGHT, index => items[index].identifier,
        range => {
          data.visibleEnd = range.end;
          return items.slice(range.start, range.end).map(item => renderListRow(id, item, catalog, t));
        }).size_full().track_scroll(scroll)
        .on_item_click((key, cx) => {
          const item = items.find(entry => entry.identifier === key);
          if (item) onOpen(item, cx);
        }))
      .child(Scrollbar.vertical(listId).absolute().inset_0());
  }

  const entries = [];
  const byKey = new Map();
  for (const group of groups) {
    const collapsed = data.view.collapsed.has(group.key);
    const groupKey = `__group__:${group.key}`;
    entries.push({ kind: "group", key: groupKey, group, collapsed });
    if (!collapsed) {
      for (const item of group.items) {
        const key = `${group.key}::${item.identifier}`;
        entries.push({ kind: "item", key, item });
        byKey.set(key, item);
      }
    }
  }
  const sizes = entries.map(entry => entry.kind === "group" ? GROUP_ROW_HEIGHT : ROW_HEIGHT);
  return div().relative().flex_1().min_h(0).px(metrics.gutter)
    .child(v_virtual_list(listId, entries.length, sizes, index => entries[index].key,
      range => {
        data.visibleEnd = range.end;
        return entries.slice(range.start, range.end).map(entry =>
          entry.kind === "group" ? renderGroupRow(id, entry, t) : renderListRow(id, entry.item, catalog, t));
      }).size_full().track_scroll(scroll)
      .on_item_click((key, cx) => {
        if (key.startsWith("__group__:")) {
          onToggleGroup(key.slice("__group__:".length), cx);
          return;
        }
        const item = byKey.get(key) ?? items.find(entry => entry.identifier === key);
        if (item) onOpen(item, cx);
      }))
    .child(Scrollbar.vertical(listId).absolute().inset_0());
}

function renderBoardCard(id, item, catalog, t) {
  const priority = normalizePriority(item.priority) > 0 ? formatPriority(item.priority) : null;
  const tone = priority ? priorityTone(priority) : "none";
  const type = resolvedType(item, catalog);
  const labels = item.labels ?? [];
  return div().pb(6).w_full().child(
    v_flex().id(`${id}-card-${item.identifier}`).h(CARD_SLOT_HEIGHT - 6).w_full().p(10).gap(6)
      .rounded(8).border_1().border_color(t.border).bg(t.background)
      .cursor_default().hover(s => s.bg(t.hover))
      .child(h_flex().min_w(0).gap(6).items_center().flex_none()
        .child(div().flex_none().text_size(11).text_color(t.dim).child(item.reference ?? item.identifier))
        .child(div().flex_1().min_w(0))
        .when(Boolean(item.parent), el => el.child(h_flex().flex_none().gap(3).items_center().text_size(10.5).text_color(t.dim)
          .child(planeIcon("layers", 10)).child(item.parent))))
      .child(div().flex_1().min_h(0).overflow_hidden().text_size(12.5).font_medium().line_height("18px").text_color(t.foreground).child(item.title))
      .child(h_flex().min_w(0).flex_none().gap(5).items_center().overflow_hidden()
        .when(Boolean(item.state), el => el.child(chip(t, [
          stateIcon(item.state, item, catalog, t, 12),
          div().max_w(84).truncate().child(item.state),
        ]).h(20).px(5)))
        .when(Boolean(type), el => el.child(chip(t, [
          typeIcon(type, item, catalog, t, 12),
          div().max_w(72).truncate().child(type),
        ]).h(20).px(5)))
        .when(Boolean(priority), el => el.child(chip(t, [
          priorityIcon(priority, t, 12),
          div().text_color(tone === "urgent" || tone === "high" ? priorityColor(priority, t) : t.foreground)
            .child(priorityLabel(priority)),
        ]).h(20).px(5)))
        .when(labels.length > 0, el => el.child(chip(t, [
          labelDot(labelColorFor(labels[0], item, catalog, t), t, 7),
          div().max_w(56).truncate().text_color(t.muted).child(labels[0]),
          ...(labels.length > 1 ? [div().flex_none().text_color(t.dim).child(`+${labels.length - 1}`)] : []),
        ]).h(20).px(5).min_w(0).flex_shrink(1))))
  );
}

export function renderBoardView({ id, data, groups, catalog, t, onOpen, onToggleGroup, onQuickAdd }) {
  return h_flex().id(`${id}-board`).flex_1().min_h(0).overflow_x_scrollbar().gap(10).px(metrics.gutter).pb(metrics.gutter).items_stretch()
    .children(groups.map(group => {
      const collapsed = data.view.collapsed.has(group.key);
      if (collapsed) {
        return v_flex().id(`${id}-col-collapsed-${group.key}`).w(38).flex_none().h_full().py(10).gap(8)
          .items_center().rounded(8).border_1().border_color(t.border).bg(t.raised)
          .cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip(`Expand ${group.label} (${group.items.length})`)
          .on_mouse_down("left", (_e, cx) => onToggleGroup(group.key, cx))
          .when(Boolean(group.prefix), el => el.child(group.prefix(t)))
          .child(div().text_size(11).text_color(t.dim).child(String(group.items.length)))
          .child(div().text_color(t.dim).child(icon("right", 12)));
      }
      const colListId = `${id}-col-list-${group.key}`;
      return v_flex().id(`${id}-col-${group.key}`).w(272).flex_none().h_full().min_h(0)
        .rounded(8).border_1().border_color(t.border).bg(t.surface || t.chrome || t.raised)
        .child(h_flex().h(38).px(10).gap(6).items_center().flex_none()
          .when(Boolean(group.prefix), el => el.child(group.prefix(t)))
          .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(group.label))
          .child(div().flex_none().text_size(11.5).text_color(t.dim).child(String(group.items.length)))
          .child(div().flex_1().min_w(0))
          .child(iconButton(`${id}-col-collapse-${group.key}`, icon("back", 12), `Collapse ${group.label}`,
            (_e, cx) => onToggleGroup(group.key, cx), t, { compact: true }))
          .child(iconButton(`${id}-col-add-${group.key}`, icon("plus", 12), `New item in ${group.label}`,
            (_e, cx) => onQuickAdd(group.defaults, cx), t, { compact: true })))
        .when(!group.items.length, el => el.child(div().px(12).py(12).text_size(12).text_color(t.dim).child("No work items")))
        .when(group.items.length > 0, el => el.child(
          div().relative().flex_1().min_h(0).px(6)
            .child(v_virtual_list(colListId, group.items.length, CARD_SLOT_HEIGHT, index => group.items[index].identifier,
              range => group.items.slice(range.start, range.end).map(item => renderBoardCard(id, item, catalog, t)))
              .size_full()
              .on_item_click((key, cx) => {
                const item = group.items.find(entry => entry.identifier === key);
                if (item) onOpen(item, cx);
              }))
            .child(Scrollbar.vertical(colListId).absolute().inset_0())
        ));
    }));
}

export function renderDisplayPopover({ id, view, t, onLayout, onGroupBy, onOrderBy, onToggleDir, onToggleEmpty, onClose }) {
  const pillBtn = (btnId, content, active, onClick) => h_flex().id(btnId).h(26).px(8).gap(5).items_center().justify_center()
    .rounded(6).border_1().border_color(active ? (t.accent || t.border) : t.border)
    .bg(active ? t.selected : t.raised).text_size(11.5).font_medium()
    .text_color(active ? t.foreground : t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(content);

  return v_flex().id(`${id}-display-popover`).w(268).p(12).gap(12).rounded(8)
    .border_1().border_color(t.border).bg(t.popover).shadow_md()
    .text_size(12).text_color(t.foreground)
    .on_mouse_down_out((_e, cx) => onClose(cx))
    .child(v_flex().gap(6)
      .child(text("Layout", t, "label"))
      .child(h_flex().gap(6)
        .child(pillBtn(`${id}-layout-list`, h_flex().gap(5).items_center().child(planeIcon("rows", 13)).child("List"),
          view.layout === "list", cx => onLayout("list", cx)).flex_1())
        .child(pillBtn(`${id}-layout-board`, h_flex().gap(5).items_center().child(planeIcon("columns", 13)).child("Board"),
          view.layout === "board", cx => onLayout("board", cx)).flex_1())))
    .child(v_flex().gap(6)
      .child(text("Group by", t, "label"))
      .child(h_flex().flex_wrap().gap(5)
        .children(GROUP_OPTIONS.map(option =>
          pillBtn(`${id}-group-${option.value}`, option.label, view.groupBy === option.value, cx => onGroupBy(option.value, cx))))))
    .child(v_flex().gap(6)
      .child(h_flex().items_center()
        .child(text("Order by", t, "label").flex_1())
        .child(pillBtn(`${id}-order-dir`, h_flex().gap(4).items_center().child(planeIcon("sort", 11)).child(view.orderDir === "asc" ? "Asc" : "Desc"),
          false, cx => onToggleDir(cx))))
      .child(h_flex().flex_wrap().gap(5)
        .children(ORDER_OPTIONS.map(option =>
          pillBtn(`${id}-order-${option.value}`, option.label, view.orderBy === option.value, cx => onOrderBy(option.value, cx))))))
    .when(view.groupBy !== "none", el => el.child(
      h_flex().id(`${id}-show-empty`).h(28).px(6).gap(8).items_center().rounded(6)
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onToggleEmpty(cx); })
        .child(checkboxMark(view.showEmpty, t))
        .child(div().text_size(12).text_color(t.foreground).child("Show empty groups"))));
}

function actionText(label, action) {
  const signer = action?.signature;
  return [label, action?.display_name || action?.actor_id || "Unknown account",
    signer && [signer.harness, signer.model, signer.reasoning_effort, signer.session_id].filter(Boolean).join(" / "),
    action?.at && new Date(action.at).toLocaleString()].filter(Boolean).join(" · ");
}

export function renderDetailView({ id, data, item, catalog, subItems, pickers, commentInput, t, actions }) {
  const retry = (suffix, action) => h_flex().flex_none().child(button(`${id}-${suffix}`, "Retry", action, t));
  const type = resolvedType(item, catalog);
  const labels = item.labels ?? [];
  const updated = relativeTime(item.updated_at);
  const created = relativeTime(item.created_at);
  const canQuickEdit = Boolean(actions.quickEdit && data.detail && !data.detailLoading);

  const propTrigger = (triggerId, content, open, onOpen) => h_flex().id(triggerId).h(26).px(8).gap(6).items_center()
    .rounded(6).border_1().border_color(open ? (t.accent || t.border) : t.border)
    .bg(open ? t.hover : t.background).text_size(12).text_color(t.foreground)
    .when(canQuickEdit && !data.inlineBusy, el => el.cursor_pointer().hover(s => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); onOpen(!open, cx); }))
    .child(content)
    .when(canQuickEdit, el => el.child(div().text_color(t.dim).child(icon("down", 11))));

  const stateTrigger = propTrigger(`${id}-inline-state-trigger`,
    h_flex().gap(6).items_center()
      .child(stateIcon(item.state, item, catalog, t, 13))
      .child(div().truncate().child(item.state || "No state")),
    Boolean(pickers?.state?.open),
    (open, cx) => actions.openInlinePicker("state", open, cx));

  const typeTrigger = propTrigger(`${id}-inline-type-trigger`,
    h_flex().gap(6).items_center()
      .child(typeIcon(type, item, catalog, t, 13))
      .child(div().truncate().child(type || "No type")),
    Boolean(pickers?.type?.open),
    (open, cx) => actions.openInlinePicker("type", open, cx));

  const priorityTrigger = propTrigger(`${id}-inline-priority-trigger`,
    h_flex().gap(6).items_center()
      .child(priorityIcon(item.priority, t, 13))
      .child(div().child(priorityLabel(item.priority))),
    Boolean(pickers?.priority?.open),
    (open, cx) => actions.openInlinePicker("priority", open, cx));

  const labelsOpen = Boolean(pickers?.labels?.open);
  const activeLabels = labelsOpen ? (pickers.labels.value() ?? labels) : labels;
  const labelsField = h_flex().id(`${id}-inline-labels`).w_full().min_w(0).flex_wrap().gap(5).items_center()
    .children(activeLabels.map(name => h_flex().id(`${id}-inline-label-${name}`).h(24).max_w(180).px(7).gap(5).flex_none().items_center()
      .rounded(6).border_1().border_color(t.border).bg(t.background)
      .text_size(12).text_color(t.foreground)
      .child(labelDot(labelColorFor(name, item, catalog, t), t, 7))
      .child(div().min_w(0).truncate().child(name))
      .when(canQuickEdit && !data.inlineBusy, el => el.child(
        div().id(`${id}-inline-label-remove-${name}`).flex_none().cursor_pointer().text_color(t.dim)
          .hover(s => s.text_color(t.foreground))
          .tooltip(`Remove ${name}`)
          .on_mouse_down("left", (_e, cx) => {
            cx.stop_propagation();
            actions.removeInlineLabel(name, cx);
          })
          .child(icon("close", 10))
      ))))
    .when(canQuickEdit, el => el.child(
      h_flex().id(`${id}-inline-labels-trigger`).h(24).px(activeLabels.length ? 7 : 8).gap(4).flex_none().items_center()
        .rounded(6).border_1().border_color(labelsOpen ? (t.accent || t.border) : t.border)
        .bg(labelsOpen ? t.hover : t.background)
        .text_size(12).text_color(activeLabels.length ? t.muted : t.dim)
        .when(!data.inlineBusy, s => s.cursor_pointer().hover(h => h.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); actions.openInlinePicker("labels", !labelsOpen, cx); }))
        .child(icon("plus", 11))
        .child(activeLabels.length ? "Add" : "Add labels")
    ))
    .when(!canQuickEdit && !activeLabels.length, el => el.child(div().text_size(12).text_color(t.dim).child("No labels")));

  return v_flex().flex_1().min_h(0)
    .when(Boolean(data.deleting), el => el.child(card(t).m(metrics.gutter)
      .child(text(`Permanently delete ${data.deleting.item.identifier}, “${data.deleting.item.title}”? This cannot be undone.`, t))
      .when(Boolean(data.deleting.error), el => el.child(message(data.deleting.error, t, { error: true }).p(0)))
      .child(h_flex().gap(metrics.gap)
        .child(button(`${id}-delete-cancel`, "Cancel", (_e, cx) => actions.cancelDelete(cx), t, { variant: "ghost", disabled: data.deleting.busy }))
        .child(button(`${id}-delete-confirm`, data.deleting.busy ? "Deleting…" : "Delete permanently", (_e, cx) => actions.confirmDelete(cx), t,
          { variant: "danger", disabled: data.deleting.busy }).bg(t.background)))))
    .child(v_flex().id(`${id}-detail`).flex_1().min_h(0).overflow_y_scrollbar().px(metrics.inset).pb(24)
      .child(v_flex().w_full().gap(16).max_w(760)
        .child(v_flex().id(`${id}-detail-header`).gap(6).pt(4)
          .when(Boolean(item.parent), el => el.child(h_flex().child(
            button(`${id}-parent-link`, h_flex().gap(5).items_center()
              .child(planeIcon("layers", 12))
              .child(`Parent: ${item.parent}`),
              (_e, cx) => actions.openIdentifier(item.parent, cx), t, { variant: "ghost", compact: true })
              .px(6).text_size(11.5).text_color(t.dim)
          )))
          .child(h_flex().gap(8).items_center()
            .child(text(item.reference ?? item.identifier, t, "meta"))
            .when(Boolean(updated), el => el.child(text(`· Updated ${updated}`, t, "meta")))
            .when(!item.creation_attribution && Boolean(created), el => el.child(text(`· Created ${created}`, t, "meta"))))
          .when(Boolean(item.creation_attribution), el => el.child(text(actionText("Created", item.creation_attribution), t, "meta")))
          .child(text(item.title, t, "detail")))
        .child(card(t).id(`${id}-properties`).gap(8)
          .when(Boolean(data.inlineError), el => el.child(message(data.inlineError, t, { error: true }).p(0)))
          .child(h_flex().gap(12).items_center().text_size(12.5)
            .child(div().w(68).flex_none().text_color(t.dim).child("State"))
            .child(pickers?.state ? pickers.state.wrap(stateTrigger, t, {
              loading: data.catalogLoading, error: data.catalogError, onRetry: (_e, cx) => actions.retryCatalog(cx),
            }) : stateTrigger))
          .child(h_flex().gap(12).items_center().text_size(12.5)
            .child(div().w(68).flex_none().text_color(t.dim).child("Type"))
            .child(pickers?.type ? pickers.type.wrap(typeTrigger, t, {
              loading: data.catalogLoading, error: data.catalogError, onRetry: (_e, cx) => actions.retryCatalog(cx),
            }) : typeTrigger))
          .child(h_flex().gap(12).items_center().text_size(12.5)
            .child(div().w(68).flex_none().text_color(t.dim).child("Priority"))
            .child(pickers?.priority ? pickers.priority.wrap(priorityTrigger, t) : priorityTrigger))
          .child(h_flex().gap(12).items_start().text_size(12.5)
            .child(div().w(68).pt(3).flex_none().text_color(t.dim).child("Labels"))
            .child(div().flex_1().min_w(0).child(pickers?.labels ? pickers.labels.wrap(labelsField, t, {
              loading: data.catalogLoading, error: data.catalogError, onRetry: (_e, cx) => actions.retryCatalog(cx),
            }) : labelsField)))
          .when(Boolean(item.parent), el => el.child(h_flex().gap(12).items_center().text_size(12.5)
            .child(div().w(68).flex_none().text_color(t.dim).child("Parent"))
            .child(button(`${id}-prop-parent`, h_flex().gap(5).items_center().child(planeIcon("layers", 12)).child(item.parent),
              (_e, cx) => actions.openIdentifier(item.parent, cx), t, { variant: "ghost", compact: true }).px(6)))))
        .when(data.detailLoading && !data.detail, el => el.child(skeleton(t).px(0)))
        .when(Boolean(data.detailError), el => el.child(message(data.detailError, t, { error: true }).px(0))
          .child(retry("item-retry", (_e, cx) => actions.retryDetail(cx))))
        .when(Boolean(data.notice), el => el.child(message(data.notice, t).px(0)))
        .when(Boolean(data.detail), el => el.child(v_flex().id(`${id}-description`).gap(6)
          .child(text("Description", t, "label"))
          .when(Boolean(item.body_edit_attribution), el => el.child(text(actionText("Last edited", item.body_edit_attribution), t, "meta")))
          .child(TextView.markdown(`${id}-description-${item.identifier}`, data.detail.description || "_No description_").selectable(true).w_full())))
        .when(Boolean(data.detail), el => el.child(v_flex().gap(6)
          .child(button(`${id}-history`, data.history ? "Hide body history" : "Body history", (_e, cx) => {
            if (data.history) { data.history = null; cx.notify(); }
            else actions.loadHistory(cx);
          }, t, { compact: true }))
          .when(data.history?.loading, view => view.child(skeleton(t)))
          .when(Boolean(data.history?.error), view => view.child(message(data.history.error, t, { error: true }))
            .child(retry("history-retry", (_e, cx) => actions.loadHistory(cx))))
          .when(data.history?.rows?.length === 0, view => view.child(text("No body edits recorded", t, "meta")))
          .children((data.history?.rows ?? []).map(change => card(t)
            .child(text(actionText("Edited", change.attribution), t, "meta"))
            .child(div().font_family("monospace").text_size(12).child(change.diff))))))
        .when(subItems.length > 0, el => el.child(v_flex().id(`${id}-sub-items`).gap(6)
          .child(text(`Sub-work items · ${subItems.length}`, t, "label"))
          .child(v_flex().rounded(8).border_1().border_color(t.border).bg(t.raised).p(4).gap(2)
            .children(subItems.map(child => h_flex().id(`${id}-sub-${child.identifier}`).h(32).px(8).gap(7).items_center()
              .rounded(6).cursor_pointer().hover(s => s.bg(t.hover))
              .on_mouse_down("left", (_e, cx) => actions.openSubItem(child, cx))
              .child(stateIcon(child.state, child, catalog, t, 13))
              .child(div().flex_none().text_size(11.5).text_color(t.dim).child(child.identifier))
              .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(child.title))
              .when(normalizePriority(child.priority) > 0, el => el.child(priorityIcon(child.priority, t, 12))))))))
        .child(v_flex().gap(10).pt(4)
          .child(text(`Comments${data.comments?.length ? ` · ${data.comments.length}` : ""}`, t, "label"))
          .when(data.commentsLoading && !data.comments?.length, el => el.child(skeleton(t).px(0)))
          .when(Boolean(data.commentsError), el => el.child(message(data.commentsError, t, { error: true }).px(0))
            .child(retry("comments-retry", (_e, cx) => actions.retryComments(cx))))
          .when(!data.commentsLoading && !data.commentsError && !data.comments?.length, el => el.child(message("No comments", t).p(0)))
          .children((data.comments ?? []).map(comment => v_flex().flex_none().gap(6).p(10).rounded(8).bg(t.raised)
            .child(h_flex().gap(8).items_center()
              .child(avatar(comment.author || "?"))
              .child(text(comment.creation_attribution ? actionText("Commented", comment.creation_attribution) : [comment.author || "Unknown author", comment.created_at ? new Date(comment.created_at).toLocaleString() : ""].filter(Boolean).join(" · "), t, "meta")))
            .when(Boolean(comment.edit_attribution), el => el.child(text(actionText("Last edited", comment.edit_attribution), t, "meta")))
            .child(TextView.markdown(`${id}-comment-${comment.id}`, comment.body).selectable(true).w_full())))
          .when(Boolean(commentInput), el => el.child(v_flex().id(`${id}-comment-composer`).gap(8).pt(4)
            .child(field(t, { height: 78 })
              .child(Textarea.new(commentInput).id(`${id}-comment-input`)
                .font_family(settings().font_family)
                .accessibility_label("Add a comment").size_full()))
            .when(Boolean(data.commentError), el => el.child(message(data.commentError, t, { error: true }).p(0)))
            .child(h_flex().justify_end()
              .child(button(`${id}-comment-submit`, data.commentBusy ? "Posting…" : "Comment",
                (_e, cx) => actions.submitComment(cx), t,
                { variant: "primary", disabled: Boolean(data.commentBusy) }))))))));
}
