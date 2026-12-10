import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Popup, TextareaState } from "gpui-base";
import { theme, notify, window } from "herdr";
import { WorkItemsPanel } from "../../lib/work-items/panel.js";
import { hasActiveFilters } from "../../lib/work-items/cache.js";
import { avatar, button, field, header, icon, iconButton, message, metrics, panel, skeleton, text, toolbar } from "../../lib/ui.js";
import { createProvider } from "./provider.js";
import {
  FILTER_FIELDS, SearchablePicker, filterFieldMeta, filtersToPills, optionsForField, pillsToFilters, renderFilterPill,
} from "./filters.js";
import {
  formatPriority, groupItems, labelColorFor, labelDot, planeIcon, priorityIcon, priorityLabel, resolvedType, sortItems, stateIcon, typeIcon,
} from "./visuals.js";
import { renderBoardView, renderDetailView, renderDisplayPopover, renderListView } from "./views.js";

const VIEW_PREFS_KEY = "plane-view-prefs";
const GROUPED_LIMIT = 2000;

function defaultView(saved = null) {
  return {
    layout: saved?.layout === "board" ? "board" : "list",
    groupBy: ["none", "state", "state_group", "type", "priority", "label"].includes(saved?.groupBy) ? saved.groupBy : "none",
    orderBy: ["updated_at", "created_at", "priority", "state", "type", "sequence_id", "title"].includes(saved?.orderBy) ? saved.orderBy : "updated_at",
    orderDir: saved?.orderDir === "asc" ? "asc" : "desc",
    showEmpty: Boolean(saved?.showEmpty),
    collapsed: new Set(Array.isArray(saved?.collapsed) ? saved.collapsed : []),
    displayOpen: false,
    filterBarOpen: Array.isArray(saved?.pills) && saved.pills.length > 0,
    pills: Array.isArray(saved?.pills)
      ? saved.pills.map(p => ({ field: p.field, op: p.op === "is_not" ? "is_not" : "is", values: [...(p.values ?? [])] }))
      : [],
  };
}

export default class Plane extends WorkItemsPanel {
  init(_props, cx) {
    this.viewPrefs = JSON.parse(localStorage.getItem(VIEW_PREFS_KEY) ?? "{}");
    this.catalogs = new Map();
    this.pendingTimers = new Set();
    const timer = cx.timer;
    super.init(createProvider(ms => new Promise(resolve => {
      let done = false;
      let task;
      task = timer.after(ms, () => {
        done = true;
        if (task) this.pendingTimers.delete(task);
        resolve();
      }, { owner: this });
      if (task && !done) this.pendingTimers.add(task);
    })), cx);
  }

  catalogState(project) {
    if (!project) return null;
    if (!this.catalogs) this.catalogs = new Map();
    if (!this.catalogs.has(project)) {
      this.catalogs.set(project, { data: null, loading: false, error: null, reloadPending: false });
    }
    return this.catalogs.get(project);
  }

  syncCatalogInto(data) {
    if (!data?.project) return;
    const cat = this.catalogState(data.project);
    if (!cat) return;
    data.catalog = cat.data;
    data.catalogLoading = cat.loading;
    data.catalogError = cat.error;
    if (cat.data) {
      for (const [fieldName, picker] of data.filterPickers ?? []) {
        picker.setOptions(optionsForField(fieldName, cat.data));
      }
      if (data.detailPickers) this.syncDetailPickerOptions(data);
      if (data.filtering) {
        for (const [name, values] of [["state", cat.data.states], ["priority", cat.data.priorities], ["label", cat.data.labels]]) {
          const choice = data.filtering.choices?.[name];
          if (choice) choice.setOptions([choice.options[0], ...values.map(value => ({ value, label: value }))]);
        }
      }
    }
    if (data.filtering) {
      data.filtering.loading = cat.loading;
      data.filtering.error = cat.error;
    }
  }

  prefsKey(space, project) {
    return space && project ? `${space}:${project}` : null;
  }

  saveViewPrefs(data) {
    const key = this.prefsKey(data?.space, data?.project);
    if (!key || !data?.view) return;
    const v = data.view;
    this.viewPrefs[key] = {
      layout: v.layout,
      groupBy: v.groupBy,
      orderBy: v.orderBy,
      orderDir: v.orderDir,
      showEmpty: v.showEmpty,
      collapsed: [...v.collapsed],
      pills: v.pills.map(p => ({ field: p.field, op: p.op, values: [...p.values] })),
    };
    localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify(this.viewPrefs));
  }

  fresh(space, project, search = this.search.value().trim(), filters = undefined, view = undefined) {
    const saved = view ?? defaultView(this.viewPrefs[this.prefsKey(space, project)]);
    const activeFilters = filters ?? pillsToFilters(saved.pills);
    const base = super.fresh(space, project, search, activeFilters);
    const grouped = saved.layout === "board" || saved.groupBy !== "none";
    const cat = this.catalogState(project);
    return {
      ...base,
      limit: grouped ? Math.max(base.limit, GROUPED_LIMIT) : base.limit,
      view: saved,
      trail: [],
      catalog: cat?.data ?? null,
      catalogLoading: Boolean(cat?.loading),
      catalogError: cat?.error ?? null,
      filterPickers: new Map(),
      addFilterPicker: null,
      detailPickers: null,
      commentInput: null,
    };
  }

  select(project, cx) {
    this.choices[this.data.space] = project.identifier;
    localStorage.setItem("projects", JSON.stringify(this.choices));
    this.releasePlaneUi(this.data);
    this.data = this.fresh(this.data.space, project.identifier);
    this.scroll.scroll_to_item(0);
    this.load(this.data, cx);
    cx.notify();
  }

  applySearch(cx) {
    const data = this.data, search = this.search.value().trim();
    if (data?.form || data?.selected || data?.deleting || data?.archive || data?.typesOpen) return;
    this.searchDue = null;
    if (!data || data.search === search) return;
    const next = this.fresh(data.space, data.project, search, data.filters, data.view);
    this.carryUiState(data, next);
    this.data = next;
    this.scroll.scroll_to_item(0);
    this.load(this.data, cx);
    cx.notify();
  }

  carryUiState(from, to) {
    to.filterPickers = from.filterPickers ?? new Map();
    to.addFilterPicker = from.addFilterPicker ?? null;
    to.filtering = from.filtering;
    this.syncCatalogInto(to);
  }

  // Ensures state & label catalogs are loaded for filters, display grouping, and inline editing.
  ensureCatalog(data, cx, force = false) {
    const project = data?.project;
    if (!project || !this.provider.filters) return;
    const cat = this.catalogState(project);
    if (cat.loading) {
      if (force) cat.reloadPending = true;
      this.syncCatalogInto(data);
      return;
    }
    if (cat.data && !force) {
      this.syncCatalogInto(data);
      return;
    }
    cat.loading = true;
    cat.error = null;
    this.syncCatalogInto(data);
    cx.spawn(async cx => {
      try {
        cat.data = await this.provider.filters(project);
        cat.error = null;
      } catch (error) {
        cat.error = String(error);
      } finally {
        cat.loading = false;
        for (const target of [this.data, data, ...this.states.values()]) {
          if (target?.project === project) this.syncCatalogInto(target);
        }
        if (cat.reloadPending) {
          cat.reloadPending = false;
          const active = this.data?.project === project ? this.data : data;
          this.ensureCatalog(active, cx, true);
        }
        cx.notify();
      }
    });
  }

  load(data, cx, refresh = false) {
    if (!data.project) return;
    if (data.loading) {
      data.reloadNeeded = true;
      data.reloadRefresh = Boolean(data.reloadRefresh || refresh);
      return;
    }
    data.loading = true; data.attempted = true; data.error = null;
    cx.spawn(async cx => {
      try {
        if (refresh) {
          await this.provider.refresh?.(data.project);
          if (data.catalog || data.view?.filterBarOpen || data.view?.pills?.length) this.ensureCatalog(data, cx, true);
        }
        const result = await this.cache.list(data.project, data.limit, data.search, data.filters);
        data.items = result.items; data.matched = result.matched;
      } catch (error) { data.error = String(error); }
      finally {
        data.loading = false;
        if (data.reloadNeeded) {
          const nextRefresh = Boolean(data.reloadRefresh);
          data.reloadNeeded = false; data.reloadRefresh = false;
          if (this.data === data || nextRefresh) this.load(data, cx, nextRefresh);
        }
        cx.notify();
      }
    });
  }

  ensureCommentInput(data) {
    if (this.provider.comment && !data.commentInput) {
      data.commentInput = TextareaState.new({ placeholder: "Add a comment (Markdown)…", rows: 3 });
    }
  }

  back(data, cx) {
    this.releaseDetailUi(data);
    if (data.trail?.length) {
      const previous = data.trail.pop();
      this.ensureCommentInput(data);
      super.open(previous, data, cx);
      return;
    }
    const refreshCatalog = Boolean(data.listStale && (data.catalog || data.view?.filterBarOpen || data.view?.pills?.length));
    super.back(data, cx);
    if (refreshCatalog) this.ensureCatalog(data, cx, true);
  }

  open(item, data, cx, refresh = false) {
    if (data.detailLoading && data.selected?.identifier === item.identifier) {
      if (refresh) {
        data.detailRefreshPending = true;
        if (this.provider.refresh) data.listStale = true;
      }
      return;
    }
    this.closePopovers(data);
    if (data.selected?.identifier !== item.identifier) this.releaseDetailUi(data);
    this.ensureCommentInput(data);
    super.open(item, data, cx, refresh);
  }

  loadComments(item, data, cx, selection = data.selection) {
    this.ensureCommentInput(data);
    super.loadComments(item, data, cx, selection);
  }

  editType(data, type, cx) {
    this.closeTypeEditor(data);
    data.typeEditor = {
      type, name: InputState.new({ value: type?.name ?? "" }), description: InputState.new({ value: type?.description ?? "" }),
      color: InputState.new({ value: type?.color ?? "", placeholder: "#3366ff" }), default: Boolean(type?.default),
    };
    cx.notify();
  }

  closeTypeEditor(data) {
    const editor = data.typeEditor;
    if (!editor) return;
    for (const field of [editor.name, editor.description, editor.color]) field.release();
    data.typeEditor = null;
  }

  saveType(data, remove, cx) {
    const editor = data.typeEditor;
    if (!editor || editor.busy) return;
    const changes = remove ? null : { name: editor.name.value(), description: editor.description.value(),
      color: editor.color.value().trim(), default: editor.default };
    editor.busy = true;
    editor.error = null;
    cx.spawn(async cx => {
      try {
        await this.provider.modifyType(data.project, editor.type, changes);
        if (data.typeEditor === editor) this.closeTypeEditor(data);
        this.ensureCatalog(data, cx, true);
        this.load(data, cx);
      } catch (error) { editor.error = String(error); }
      finally { editor.busy = false; cx.notify(); }
    });
    cx.notify();
  }

  typeSettings(data, cx, t) {
    const id = this.id, editor = data.typeEditor;
    const view = v_flex().id(`${id}-types`).flex_1().min_h(0).overflow_y_scrollbar().px(metrics.inset).gap(8);
    if (!editor) return view.child(h_flex().items_center().justify_between()
      .child(text("Project work item types", t, "label"))
      .child(button(`${id}-type-new`, "New type", (_e, cx) => this.editType(data, null, cx), t)))
      .when(Boolean(data.catalogError), el => el.child(message(data.catalogError, t, { error: true }))
        .child(button(`${id}-types-retry`, "Retry", (_e, cx) => this.ensureCatalog(data, cx, true), t)))
      .when(data.catalogLoading, el => el.child(skeleton(t)))
      .children((data.catalog?.typeDetails ?? []).map(type => button(`${id}-type-${type.id}`,
        h_flex().gap(8).items_center().child(typeIcon(type.name, null, data.catalog, t, 14)).child(type.name)
          .when(type.default, el => el.child(text("Default", t, "meta"))),
        (_e, cx) => this.editType(data, type, cx), t, { variant: "ghost" })));
    return view.child(text(editor.type ? "Edit work item type" : "New work item type", t, "label"))
      .children(["name", "description", "color"].map(key => v_flex().gap(4)
        .child(text(key[0].toUpperCase() + key.slice(1), t, "meta"))
        .child(field(t).child(Input.new(editor[key]).id(`${id}-type-${key}`).accessibility_label(key).flex_1()))))
      .child(button(`${id}-type-default`, editor.default ? "Default type ✓" : "Set as default", (_e, cx) => {
        editor.default = !editor.default; cx.notify();
      }, t, { disabled: editor.type?.default || editor.busy, selected: editor.default }))
      .when(Boolean(editor.error), el => el.child(message(editor.error, t, { error: true })))
      .child(h_flex().gap(6)
        .child(button(`${id}-type-cancel`, "Cancel", (_e, cx) => { this.closeTypeEditor(data); cx.notify(); }, t, { disabled: editor.busy }))
        .child(button(`${id}-type-save`, "Save", (_e, cx) => this.saveType(data, false, cx), t, { disabled: editor.busy, variant: "primary" }))
        .when(editor.type && !editor.type.default, el => el.child(button(`${id}-type-remove`, editor.confirmRemove ? "Confirm removal" : "Remove type", (_e, cx) => {
          if (editor.confirmRemove) this.saveType(data, true, cx);
          else { editor.confirmRemove = true; cx.notify(); }
        }, t, { disabled: editor.busy, variant: "danger" }))));
  }

  showArchive(data, cx) {
    const archive = data.archive = { loading: true };
    cx.spawn(async cx => {
      try { archive.rows = await this.provider.archivedItems(data.project); }
      catch (error) { archive.error = String(error); }
      finally { archive.loading = false; cx.notify(); }
    });
    cx.notify();
  }

  setArchived(data, item, archived, cx) {
    if (data.archiveBusy) return;
    data.archiveBusy = true;
    cx.spawn(async cx => {
      try {
        await this.provider.setArchived(data.project, item, archived);
        this.cache.remove(data.project, item.identifier);
        if (archived && data.selected?.identifier === item.identifier) {
          data.trail = [];
          this.back(data, cx);
        }
        if (data.archive?.rows) data.archive.rows = data.archive.rows.filter(row => row.id !== item.id);
        this.load(data, cx);
        notify({ title: `${archived ? "Archived" : "Restored"} ${item.identifier}`, level: "success" });
      } catch (error) { notify({ title: archived ? "Archive failed" : "Restore failed", body: String(error), level: "error" }); }
      finally { data.archiveBusy = false; cx.notify(); }
    });
    cx.notify();
  }

  loadHistory(data, cx) {
    const item = data.selected;
    const state = data.history = { loading: true };
    cx.spawn(async cx => {
      try { state.rows = await this.provider.bodyHistory(item.identifier, item); }
      catch (error) { state.error = String(error); }
      finally { state.loading = false; cx.notify(); }
    });
    cx.notify();
  }

  openRelated(item, data, cx) {
    if (!item) return;
    if (data.selected) data.trail = [...(data.trail ?? []), data.detail ?? data.selected];
    this.open(item, data, cx);
  }

  openByIdentifier(identifier, data, cx) {
    const existing = data.items.find(row => row.identifier === identifier)
      ?? this.cache.data.lists[data.project]?.items?.find(row => row.identifier === identifier);
    this.openRelated(existing ?? { identifier, title: identifier }, data, cx);
  }

  closePopovers(data, except = null) {
    if (!data) return;
    if (data.view && except !== "display") data.view.displayOpen = false;
    if (data.addFilterPicker && except !== data.addFilterPicker) data.addFilterPicker.open = false;
    for (const picker of data.filterPickers?.values() ?? []) if (picker !== except) picker.open = false;
    for (const picker of Object.values(data.detailPickers ?? {})) if (picker !== except) picker.open = false;
  }

  ensureAddFilterPicker(data, cx) {
    if (!data.addFilterPicker) {
      data.addFilterPicker = new SearchablePicker({
        id: `${this.id}-add-filter`,
        placeholder: "Filter by…",
        options: FILTER_FIELDS.map(field => ({
          value: field.key,
          label: field.label,
          prefix: t => div().text_color(t.dim).child(planeIcon(field.icon, 13)),
        })),
        onChange: (fieldKey, cx) => this.addOrOpenFilterPill(this.data, fieldKey, cx),
      }, cx);
    }
    return data.addFilterPicker;
  }

  ensureFilterPicker(data, fieldKey, cx) {
    if (!data.filterPickers) data.filterPickers = new Map();
    let picker = data.filterPickers.get(fieldKey);
    const pill = data.view.pills.find(p => p.field === fieldKey);
    if (!picker) {
      picker = new SearchablePicker({
        id: `${this.id}-filter-${fieldKey}`,
        multiple: true,
        placeholder: "Search",
        value: pill?.values ?? [],
        options: optionsForField(fieldKey, data.catalog),
        onChange: (values, cx) => {
          const current = this.data;
          const target = current.view.pills.find(p => p.field === fieldKey);
          if (target) target.values = [...values];
          this.commitFilters(current, cx);
        },
      }, cx);
      data.filterPickers.set(fieldKey, picker);
    } else if (pill) {
      picker.setValue(pill.values);
    }
    return picker;
  }

  toggleFilters(data, cx) {
    this.ensureCatalog(data, cx);
    const view = data.view;
    if (!view.filterBarOpen) {
      view.filterBarOpen = true;
      if (!view.pills.length) {
        const addPicker = this.ensureAddFilterPicker(data, cx);
        this.closePopovers(data, addPicker);
        addPicker.setOpen(true, cx);
        return;
      }
    } else if (!view.pills.length) {
      view.filterBarOpen = false;
      this.closePopovers(data);
    } else {
      view.filterBarOpen = false;
      this.closePopovers(data);
    }
    cx.notify();
  }

  addOrOpenFilterPill(data, fieldKey, cx) {
    this.ensureCatalog(data, cx);
    data.view.filterBarOpen = true;
    let pill = data.view.pills.find(p => p.field === fieldKey);
    if (!pill) {
      pill = { field: fieldKey, op: "is", values: [] };
      data.view.pills = [...data.view.pills, pill];
    }
    const picker = this.ensureFilterPicker(data, fieldKey, cx);
    picker.setOptions(optionsForField(fieldKey, data.catalog));
    this.closePopovers(data, picker);
    picker.setOpen(true, cx);
    this.saveViewPrefs(data);
    cx.notify();
  }

  toggleFilterOp(data, fieldKey, cx) {
    const pill = data.view.pills.find(p => p.field === fieldKey);
    if (!pill) return;
    pill.op = pill.op === "is_not" ? "is" : "is_not";
    this.commitFilters(data, cx);
  }

  removeFilterPill(data, fieldKey, cx) {
    data.view.pills = data.view.pills.filter(p => p.field !== fieldKey);
    const picker = data.filterPickers?.get(fieldKey);
    if (picker) { picker.release(); data.filterPickers.delete(fieldKey); }
    this.commitFilters(data, cx);
  }

  clearAllFilters(data, cx) {
    for (const picker of data.filterPickers?.values() ?? []) picker.release();
    data.filterPickers?.clear();
    data.view.pills = [];
    this.closePopovers(data);
    this.commitFilters(data, cx);
  }

  commitFilters(data, cx) {
    const filters = pillsToFilters(data.view.pills);
    this.saveViewPrefs(data);
    this.searchDue = null;
    const next = this.fresh(data.space, data.project, this.search.value().trim(), filters, data.view);
    this.carryUiState(data, next);
    this.data = next;
    this.scroll.scroll_to_item(0);
    this.load(this.data, cx);
    cx.notify();
  }

  setLayout(data, nextLayout, cx) {
    data.view.layout = nextLayout;
    if (nextLayout === "board" && data.view.groupBy === "none") {
      data.view.groupBy = "state";
      data.view.showEmpty = true;
    }
    this.onGroupingChanged(data, cx);
  }

  setGroupBy(data, groupBy, cx) {
    data.view.groupBy = groupBy;
    if (groupBy === "none" && data.view.layout === "board") data.view.layout = "list";
    data.view.collapsed.clear();
    this.onGroupingChanged(data, cx);
  }

  onGroupingChanged(data, cx) {
    this.saveViewPrefs(data);
    const needsCatalog = data.view.groupBy === "state" || data.view.groupBy === "type" || data.view.groupBy === "label"
      || data.view.orderBy === "state" || data.view.orderBy === "type";
    if (needsCatalog) this.ensureCatalog(data, cx);
    const grouped = data.view.layout === "board" || data.view.groupBy !== "none";
    if (grouped && data.limit < GROUPED_LIMIT) {
      data.limit = GROUPED_LIMIT;
      this.load(data, cx);
    }
    cx.notify();
  }

  setOrderBy(data, orderBy, cx) {
    data.view.orderBy = orderBy;
    if (orderBy === "state" || orderBy === "type") this.ensureCatalog(data, cx);
    this.saveViewPrefs(data);
    cx.notify();
  }

  toggleOrderDir(data, cx) {
    data.view.orderDir = data.view.orderDir === "asc" ? "desc" : "asc";
    this.saveViewPrefs(data);
    cx.notify();
  }

  toggleShowEmpty(data, cx) {
    data.view.showEmpty = !data.view.showEmpty;
    this.saveViewPrefs(data);
    cx.notify();
  }

  toggleGroupCollapse(data, groupKey, cx) {
    if (data.view.collapsed.has(groupKey)) data.view.collapsed.delete(groupKey);
    else data.view.collapsed.add(groupKey);
    this.saveViewPrefs(data);
    cx.notify();
  }

  formatFieldOption(name, value, fields) {
    if (name === "state") {
      return {
        value,
        label: value || "Default state",
        prefix: value ? t => stateIcon(value, null, fields, t, 14) : undefined,
      };
    }
    if (name === "type") {
      return {
        value,
        label: value || "No type",
        prefix: value ? t => typeIcon(value, null, fields, t, 14) : undefined,
      };
    }
    if (name === "priority") {
      return {
        value,
        label: priorityLabel(value),
        prefix: t => priorityIcon(value, t, 14),
      };
    }
    if (name === "labels") {
      return {
        value,
        label: value,
        prefix: t => labelDot(labelColorFor(value, null, fields, t), t, 8),
      };
    }
    return { value, label: value };
  }

  inlineTypeOptions(catalog) {
    return [
      { value: "", label: "No type", prefix: t => typeIcon(null, null, catalog, t, 14) },
      ...optionsForField("type", catalog),
    ];
  }

  ensureDetailPicker(data, kind, cx) {
    const item = data.detail ?? data.selected;
    if (!item || !this.provider.save) return null;
    if (!data.detailPickers) data.detailPickers = {};
    const currentType = resolvedType(item, data.catalog) ?? "";
    if (!data.detailPickers[kind]) {
      if (kind === "state") {
        data.detailPickers.state = new SearchablePicker({
          id: `${this.id}-inline-state`,
          placeholder: "Change state…",
          value: item.state ?? "",
          options: optionsForField("state", data.catalog),
          onChange: (value, cx) => this.quickUpdate(data, { state: value }, cx),
        }, cx);
      } else if (kind === "type") {
        data.detailPickers.type = new SearchablePicker({
          id: `${this.id}-inline-type`,
          placeholder: "Change type…",
          value: currentType,
          options: this.inlineTypeOptions(data.catalog),
          onChange: (value, cx) => this.quickUpdate(data, { type: value }, cx),
        }, cx);
      } else if (kind === "priority") {
        data.detailPickers.priority = new SearchablePicker({
          id: `${this.id}-inline-priority`,
          placeholder: "Change priority…",
          value: formatPriority(item.priority),
          options: optionsForField("priority", data.catalog),
          onChange: (value, cx) => this.quickUpdate(data, { priority: value }, cx),
        }, cx);
      } else if (kind === "labels") {
        data.detailPickers.labels = new SearchablePicker({
          id: `${this.id}-inline-labels`,
          multiple: true,
          placeholder: "Filter labels…",
          value: item.labels ?? [],
          options: optionsForField("label", data.catalog),
          onClose: cx => {
            const current = data.detail;
            const nextLabels = data.detailPickers?.labels?.value() ?? [];
            if (current && JSON.stringify([...nextLabels].sort()) !== JSON.stringify([...(current.labels ?? [])].sort())) {
              this.quickUpdate(data, { labels: nextLabels }, cx);
            }
          },
        }, cx);
      }
    }
    const picker = data.detailPickers[kind];
    if (picker && !picker.open) {
      if (kind === "state") picker.setValue(item.state ?? "");
      else if (kind === "type") picker.setValue(currentType);
      else if (kind === "priority") picker.setValue(formatPriority(item.priority));
      else if (kind === "labels") picker.setValue(item.labels ?? []);
      picker.setOptions(kind === "type" ? this.inlineTypeOptions(data.catalog) : optionsForField(kind === "labels" ? "label" : kind, data.catalog));
    }
    return picker;
  }

  syncDetailPickerOptions(data) {
    if (!data.detailPickers) return;
    data.detailPickers.state?.setOptions(optionsForField("state", data.catalog));
    data.detailPickers.type?.setOptions(this.inlineTypeOptions(data.catalog));
    data.detailPickers.priority?.setOptions(optionsForField("priority", data.catalog));
    data.detailPickers.labels?.setOptions(optionsForField("label", data.catalog));
  }

  openInlinePicker(data, kind, open, cx) {
    const picker = this.ensureDetailPicker(data, kind, cx);
    if (!picker) return;
    if (open) {
      if (kind === "state" || kind === "type" || kind === "labels") this.ensureCatalog(data, cx);
      this.closePopovers(data, picker);
    }
    picker.setOpen(open, cx);
  }

  removeInlineLabel(data, labelName, cx) {
    const item = data.detail ?? data.selected;
    if (!item || !this.provider.save || data.inlineBusy) return;
    const picker = data.detailPickers?.labels;
    if (picker?.open) {
      picker.removeValue(labelName, cx);
      return;
    }
    const current = item.labels ?? [];
    if (!current.includes(labelName)) return;
    const nextLabels = current.filter(name => name !== labelName);
    picker?.setValue(nextLabels);
    this.quickUpdate(data, { labels: nextLabels }, cx);
  }

  quickUpdate(data, patch, cx) {
    const base = data.detail;
    if (!this.provider.save || !base || data.inlineBusy) return;
    const currentType = resolvedType(base, data.catalog) ?? "";
    const nextType = patch.type !== undefined ? patch.type : currentType;
    const fields = {
      title: base.title,
      state: patch.state ?? (base.state ?? ""),
      ...(patch.type !== undefined ? { type: patch.type } : {}),
      priority: patch.priority ?? (base.priority ?? this.provider.defaultPriority),
      labels: patch.labels ?? [...(base.labels ?? [])],
      parent: base.parent ?? null,
      description: base.description ?? "",
    };
    const previousDetail = data.detail;
    const previousSelected = data.selected;
    const stateMeta = data.catalog?.stateDetails?.find(state => state.name === fields.state) ?? null;
    const typeMeta = data.catalog?.typeDetails?.find(type => type.name === nextType) ?? null;
    const optimistic = {
      ...base,
      state: fields.state || null,
      state_group: stateMeta ? stateMeta.group : (patch.state === undefined ? base.state_group : null),
      state_color: stateMeta ? stateMeta.color : (patch.state === undefined ? base.state_color : null),
      type: nextType || null,
      type_id: typeMeta ? typeMeta.id : (nextType ? (patch.type === undefined ? base.type_id : null) : null),
      type_color: typeMeta ? typeMeta.color : (nextType ? (patch.type === undefined ? base.type_color : null) : null),
      priority: fields.priority,
      labels: [...fields.labels],
      label_details: fields.labels.map(name => ({ name, color: labelColorFor(name, base, data.catalog, theme()) })),
    };
    if (data.selected?.identifier === base.identifier) {
      data.detail = optimistic;
      data.selected = optimistic;
    }
    data.inlineBusy = true;
    data.inlineError = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const { item, warning } = await this.provider.save(data.project, base, fields);
        this.cache.remember(data.project, item, false);
        if (!data.search && !hasActiveFilters(data.filters)) Object.assign(data, this.cache.data.lists[data.project]);
        else this.load(data, cx);
        if (data.selected?.identifier === base.identifier) {
          data.selected = item;
          data.detail = item;
          data.notice = warning;
        }
        notify({ title: `Updated ${item.identifier}`, body: warning, level: warning ? "warning" : "success" });
      } catch (error) {
        if (data.selected?.identifier === base.identifier) {
          data.detail = previousDetail;
          data.selected = previousSelected;
        }
        data.inlineError = String(error);
      } finally {
        data.inlineBusy = false;
        cx.notify();
      }
    });
  }

  postComment(data, cx) {
    const item = data.detail ?? data.selected;
    const body = data.commentInput?.value().trim() ?? "";
    if (!this.provider.comment || !item || !body || data.commentBusy) return;
    data.commentBusy = true;
    data.commentError = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const created = await this.provider.comment(item, body);
        data.commentInput?.set_value("");
        const current = [...(data.comments ?? []), created];
        data.comments = current;
        this.cache.data.comments[item.identifier] = current;
        this.cache.touch("comments", item.identifier);
        this.cache.save();
        notify({ title: `Commented on ${item.identifier}`, level: "success" });
      } catch (error) {
        data.commentError = String(error);
      } finally {
        data.commentBusy = false;
        cx.notify();
      }
    });
  }

  subItemsFor(data, identifier) {
    const seen = new Set(), result = [];
    for (const list of [this.cache.data.lists[data.project]?.items ?? [], data.items ?? []]) {
      for (const row of list) {
        if (row.parent === identifier && !seen.has(row.identifier)) {
          seen.add(row.identifier);
          result.push(row);
        }
      }
    }
    return result;
  }

  releaseDetailUi(data) {
    if (!data) return;
    for (const picker of Object.values(data.detailPickers ?? {})) picker.release();
    data.detailPickers = null;
    data.history = null;
    data.commentInput?.release();
    data.commentInput = null;
    data.inlineError = null;
    data.commentError = null;
  }

  releasePlaneUi(data) {
    if (!data) return;
    this.releaseDetailUi(data);
    this.closeTypeEditor(data);
    for (const picker of data.filterPickers?.values() ?? []) picker.release();
    data.filterPickers?.clear();
    data.addFilterPicker?.release();
    data.addFilterPicker = null;
  }

  releaseState(data) {
    super.releaseState(data);
    this.releasePlaneUi(data);
  }

  renderFilterBar(data, t) {
    const view = data.view;
    const addPicker = data.addFilterPicker;
    const addOpen = Boolean(addPicker?.open);
    const addTrigger = h_flex().id(`${this.id}-add-filter-btn`).size(28).flex_none().items_center().justify_center()
      .rounded(7).border_1().border_color(t.border)
      .bg(addOpen ? t.hover : t.raised).text_color(addOpen ? t.foreground : t.dim)
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Add filter")
      .on_mouse_down("left", (_e, cx) => {
        cx.stop_propagation();
        this.ensureCatalog(data, cx);
        const picker = this.ensureAddFilterPicker(data, cx);
        if (!addOpen) this.closePopovers(data, picker);
        picker.setOpen(!addOpen, cx);
      })
      .child(planeIcon("filter-plus", 14));

    return v_flex().id(`${this.id}-filter-bar`).flex_none().px(metrics.gutter).pt(2).pb(4).gap(6)
      .child(h_flex().flex_wrap().gap(6).items_center()
        .children(view.pills.map(pill => {
          const picker = data.filterPickers?.get(pill.field) ?? null;
          return renderFilterPill({
            idPrefix: `${this.id}-filter-${pill.field}`,
            pill, picker,
            options: picker ? picker.options : optionsForField(pill.field, data.catalog),
            t,
            loading: data.catalogLoading,
            error: data.catalogError,
            onRetry: (_e, cx) => this.ensureCatalog(data, cx, true),
            onToggleOp: cx => this.toggleFilterOp(data, pill.field, cx),
            onOpen: (open, cx) => {
              const target = this.ensureFilterPicker(data, pill.field, cx);
              if (open) {
                this.ensureCatalog(data, cx);
                this.closePopovers(data, target);
              }
              target.setOpen(open, cx);
            },
            onRemove: cx => this.removeFilterPill(data, pill.field, cx),
          });
        }))
        .child(addPicker ? addPicker.wrap(addTrigger, t, { width: 200, emptyText: "No filter fields" }) : addTrigger)
        .when(view.pills.length > 0, el => el.child(
          button(`${this.id}-filters-clear`, "Clear", (_e, cx) => this.clearAllFilters(data, cx), t, { variant: "ghost", compact: true })
            .h(26).px(6).text_size(11.5).text_color(t.dim)
        )))
      .when(Boolean(data.catalogError), el => el.child(h_flex().gap(8).items_center()
        .child(message(data.catalogError, t, { error: true }).p(0))
        .child(button(`${this.id}-filters-retry`, "Retry filters", (_e, cx) => this.ensureCatalog(data, cx, true), t, { compact: true }))));
  }

  render(cx) {
    const t = theme(), id = this.id, data = this.sync();
    if (!data.view) data.view = defaultView(this.viewPrefs[this.prefsKey(data.space, data.project)]);
    if (data.project && !data.attempted) {
      const viewed = this.visible() && window().active !== false ? data.space ?? "" : null;
      const returning = viewed !== null && this.viewed !== undefined && viewed !== this.viewed;
      if (returning) this.viewed = viewed;
      this.load(data, cx, returning);
    }
    const project = this.projects.find(p => p.identifier === data.project), picker = data.choosing || !data.project;
    const refreshing = picker ? this.projectsLoading : data.selected ? data.detailLoading : data.loading;
    const retry = (suffix, action) => toolbar(t).pt(0).child(button(`${id}-${suffix}`, "Retry", action, t));
    const detail = !picker && Boolean(data.selected);
    const listing = !picker && !data.form && !data.selected && !data.archive && !data.typesOpen;
    const filtered = hasActiveFilters(data.filters);
    const activeFilterCount = data.view.pills.filter(p => p.values.length > 0).length;

    const displayOpen = Boolean(data.view.displayOpen);
    const displayTrigger = iconButton(`${id}-display`, planeIcon("sliders", 14), "Display options",
      (_e, cx) => {
        if (!displayOpen) this.closePopovers(data, "display");
        data.view.displayOpen = !displayOpen;
        cx.notify();
      }, t, { selected: displayOpen || data.view.layout === "board" || data.view.groupBy !== "none" });

    const sorted = listing ? sortItems(data.items, data.view.orderBy, data.view.orderDir, data.catalog) : [];
    const groups = listing ? groupItems(sorted, data.view.groupBy, data.catalog, data.view.showEmpty) : [];
    const item = detail ? (data.detail ?? data.selected) : null;
    const backLabel = data.trail?.length ? data.trail.at(-1).identifier : this.provider.itemsLabel;

    return panel(id, t)
      .when(!data.form && !data.deleting, el => el.child(header(t).pl(metrics.gutter)
        .when(detail, el => el.child(button(`${id}-back`, h_flex().gap(4).items_center().child(icon("back", 11)).child(backLabel),
          (_e, cx) => this.back(data, cx), t, { variant: "ghost" }).px(6).text_size(11.5).text_color(t.dim)))
        .when(!picker && (data.archive || data.typesOpen), el => el.child(button(`${id}-archive-back`, "‹ Work items", (_e, cx) => { data.archive = null; data.typesOpen = false; this.closeTypeEditor(data); cx.notify(); }, t, { variant: "ghost", disabled: data.typeEditor?.busy })))
        .when(!detail && !data.archive && !data.typesOpen, el => el.child(button(`${id}-project`, h_flex().min_w(0).gap(4).items_center()
          .child(div().min_w(0).truncate().child(project?.name ?? data.project ?? "Choose project")).child(icon(picker ? "right" : "down", 11)), (_e, cx) => {
          data.choosing = !picker; if (!this.projects.length && !this.projectsLoading) this.loadProjects(cx); cx.notify();
        }, t, { variant: "ghost" }).px(6).flex_shrink(1).min_w(0).text_size(11.5).text_color(t.dim).accessibility_label(`${this.provider.title} project`)))
        .child(div().flex_1().min_w(0))
        .when(listing, el => el
          .child(button(`${id}-types-open`, "Types", (_e, cx) => {
            data.typesOpen = true; this.ensureCatalog(data, cx); cx.notify();
          }, t, { compact: true, variant: "ghost" }))
          .child(button(`${id}-archived`, "Archived", (_e, cx) => this.showArchive(data, cx), t, { compact: true, variant: "ghost" }))
          .child(iconButton(`${id}-view-list`, planeIcon("rows", 14), "List view",
            (_e, cx) => this.setLayout(data, "list", cx), t, { selected: data.view.layout === "list" }))
          .child(iconButton(`${id}-view-board`, planeIcon("columns", 14), "Board view",
            (_e, cx) => this.setLayout(data, "board", cx), t, { selected: data.view.layout === "board" }))
          .child(Popup.new(`${id}-display-popup`, displayTrigger).anchor("bottom_right")
            .when(displayOpen, pop => pop.content(renderDisplayPopover({
              id, view: data.view, t,
              onLayout: (next, cx) => this.setLayout(data, next, cx),
              onGroupBy: (next, cx) => this.setGroupBy(data, next, cx),
              onOrderBy: (next, cx) => this.setOrderBy(data, next, cx),
              onToggleDir: cx => this.toggleOrderDir(data, cx),
              onToggleEmpty: cx => this.toggleShowEmpty(data, cx),
              onClose: cx => { data.view.displayOpen = false; cx.notify(); },
            }))))
          .when(Boolean(this.provider.filters), el => el.child(iconButton(`${id}-filters`, icon("filter"),
            activeFilterCount ? `Filters · ${activeFilterCount}` : "Filters", (_e, cx) => this.toggleFilters(data, cx), t,
            { selected: data.view.filterBarOpen || filtered })))
          .when(Boolean(this.provider.save), el => el.child(iconButton(`${id}-new`, icon("plus"), "New work item",
            (_e, cx) => this.startForm(data, null, cx), t))))
        .when(detail && Boolean(item), el => el
          .child(iconButton(`${id}-copy-id`, planeIcon("copy", 13), `Copy ${item.identifier}`, (_e, cx) => {
            cx.write_to_clipboard?.(item.identifier);
            notify({ title: `Copied ${item.identifier}`, level: "info" });
          }, t))
          .when(Boolean(item.web_url), el => el.child(iconButton(`${id}-open-web`, planeIcon("external-link", 13), "Open in Plane web",
            (_e, cx) => cx.open_url?.(item.web_url), t)))
          .when(Boolean(data.detail) && !data.detailLoading && Boolean(this.provider.save), el => el
            .child(button(`${id}-archive`, "Archive", (_e, cx) => this.setArchived(data, item, true, cx), t, { compact: true, disabled: data.archiveBusy }))
            .child(iconButton(`${id}-edit`, icon("edit"), "Edit", (_e, cx) => this.startForm(data, data.detail, cx), t))
            .child(iconButton(`${id}-delete`, icon("trash"), "Delete", (_e, cx) => { data.deleting = { item: data.detail }; cx.notify(); }, t, { variant: "danger" }))))
        .when(refreshing, el => el.child(h_flex().id(`${id}-refreshing`).size(metrics.control).flex_none().items_center().justify_center().child(icon("spinner"))))))
      .when(!picker && data.typesOpen, el => el.child(this.typeSettings(data, cx, t)))
      .when(!picker && Boolean(data.archive), el => el.child(v_flex().id(`${id}-archive-list`).min_h(0).flex_1().overflow_y_scrollbar().px(metrics.inset).gap(6)
        .child(text("Archived work items", t, "label"))
        .when(data.archive.loading, view => view.child(skeleton(t)))
        .when(Boolean(data.archive.error), view => view.child(message(data.archive.error, t, { error: true }))
          .child(retry("archive-retry", (_e, cx) => this.showArchive(data, cx))))
        .when(data.archive.rows?.length === 0, view => view.child(message("No archived work items", t)))
        .children((data.archive.rows ?? []).map(row => h_flex().gap(8).items_center()
          .child(text(row.identifier, t, "meta")).child(div().flex_1().min_w(0).child(row.title))
          .child(button(`${id}-restore-${row.id}`, "Restore", (_e, cx) => this.setArchived(data, row, false, cx), t, { compact: true, disabled: data.archiveBusy }))))))
      .when(Boolean(data.form), el => el.child(this.formView(data, t)))
      .when(picker && !data.form, el => el.child(v_flex().id(`${id}-projects`).flex_1().min_h(0).overflow_y_scrollbar().px(metrics.gutter).pb(metrics.gutter)
        .when(this.projectsLoading && !this.projects.length, el => el.child(skeleton(t).px(metrics.gutter)))
        .when(Boolean(this.projectsError), el => el.child(message(this.projectsError, t, { error: true }).px(metrics.gutter))
          .child(retry("projects-retry", (_e, cx) => { this.loadProjects(cx); cx.notify(); }).px(metrics.gutter)))
        .when(!this.projectsLoading && !this.projectsError && !this.projects.length, el => el.child(message(`No ${this.provider.title} projects`, t).px(metrics.gutter)))
        .children(this.projects.map(p => button(`project-${p.identifier}`, h_flex().w_full().min_w(0).gap(9).items_center()
          .child(avatar(p.name))
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_normal().text_color(t.foreground).child(p.name))
          .child(text(p.code ?? p.identifier, t, "meta").flex_none()), (_e, cx) => this.select(p, cx), t,
          { variant: "ghost", selected: p.identifier === data.project })
          .h(metrics.row).px(8).rounded(8).justify_start().accessibility_label(p.name)))))
      .when(detail && !data.form, el => el.child(renderDetailView({
        id, data, item, catalog: data.catalog,
        subItems: this.subItemsFor(data, item.identifier),
        pickers: data.detailPickers,
        commentInput: data.commentInput,
        t,
        actions: {
          quickEdit: Boolean(this.provider.save),
          openInlinePicker: (kind, open, cx) => this.openInlinePicker(data, kind, open, cx),
          removeInlineLabel: (name, cx) => this.removeInlineLabel(data, name, cx),
          retryCatalog: cx => this.ensureCatalog(data, cx, true),
          loadHistory: cx => this.loadHistory(data, cx),
          retryDetail: cx => this.open(data.selected, data, cx),
          retryComments: cx => this.loadComments(data.selected, data, cx),
          cancelDelete: cx => { data.deleting = null; cx.notify(); },
          confirmDelete: cx => this.deleteItem(data, cx),
          openIdentifier: (identifier, cx) => this.openByIdentifier(identifier, data, cx),
          openSubItem: (child, cx) => this.openRelated(child, data, cx),
          submitComment: cx => this.postComment(data, cx),
        },
      })))
      .when(listing, el => el
        .child(field(t).flex_none().mx(metrics.gutter).mb(4)
          .child(div().flex_none().text_color(t.dim).child(icon("search")))
          .child(Input.new(this.search).id(`${id}-search`).accessibility_label(`Search ${this.provider.itemsLabel.toLowerCase()}`).flex_1())
          .when(Boolean(this.search.value()), el => el.child(iconButton(`${id}-search-clear`, icon("close", 12), "Clear search",
            (_e, cx) => { this.search.set_value(""); this.applySearch(cx); }, t, { compact: true }))))
        .when(data.view.filterBarOpen || data.view.pills.length > 0, el => el.child(this.renderFilterBar(data, t)))
        .child(h_flex().flex_none().px(metrics.inset).pt(4).pb(4).gap(8).items_center()
          .child(text(`${data.items.length} of ${data.matched} ${this.provider.itemsLabel.toLowerCase()}`, t, "label").truncate())
          .when(data.view.groupBy !== "none", el => el.child(text(`· Grouped by ${data.view.groupBy.replace("_", " ")}`, t, "meta"))))
        .when(Boolean(data.error), el => el.child(message(data.error, t, { error: true }))
          .child(retry("list-retry", (_e, cx) => { this.load(data, cx); cx.notify(); })))
        .when(!data.loading && !data.error && !data.items.length, el => el.child(message(data.search || filtered ? "No matching work items" : `No ${this.provider.itemsLabel.toLowerCase()} in this project`, t)))
        .when(data.loading && !data.items.length, el => el.child(skeleton(t)))
        .when(data.items.length > 0 && data.view.layout === "list", el => el.child(renderListView({
          id, data, items: sorted, groups, groupBy: data.view.groupBy, catalog: data.catalog, scroll: this.scroll, t,
          onOpen: (selected, cx) => this.open(selected, data, cx),
          onToggleGroup: (groupKey, cx) => this.toggleGroupCollapse(data, groupKey, cx),
        })))
        .when(data.view.layout === "board" && (data.items.length > 0 || data.view.showEmpty), el => el.child(renderBoardView({
          id, data, groups, catalog: data.catalog, t,
          onOpen: (selected, cx) => this.open(selected, data, cx),
          onToggleGroup: (groupKey, cx) => this.toggleGroupCollapse(data, groupKey, cx),
          onQuickAdd: (defaults, cx) => this.startForm(data, null, cx, defaults),
        }))));
  }
}
