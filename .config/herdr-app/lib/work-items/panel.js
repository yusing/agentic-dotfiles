import { View, div } from "gpui-kit";
import { h_flex, v_flex, TextView, Scrollbar, v_virtual_list, InputState, Input, TextareaState, Textarea, VirtualListScrollHandle } from "gpui-base";
import { spaces, theme, layout, notify, settings, window } from "herdr";
import { WorkItemsCache, hasActiveFilters } from "./cache.js";
import { Choice } from "./choice.js";
import { button, iconButton, icon, text, avatar, field, row, card, panel, header, toolbar, message, metrics, skeleton } from "../ui.js";

export class WorkItemsPanel extends View {
  init(provider, cx) {
    this.provider = provider; this.id = provider.id;
    this.choices = JSON.parse(localStorage.getItem("projects") ?? "{}");
    this.cache = new WorkItemsCache(provider); this.projects = this.cache.data.projects;
    this.search = InputState.new({ placeholder: `Search ${provider.itemsLabel.toLowerCase()}…` });
    this.search.on("change", (_e, cx) => { this.searchDue = Date.now() + 300; cx.notify(); });
    this.search.on("submit", (_e, cx) => this.applySearch(cx));
    this.scroll = VirtualListScrollHandle.new();
    // States of spaces other than the shown one, kept while this copy lives.
    this.states = new Map();
    this.loadProjects(cx);
    if (provider.automaticRefresh !== false) cx.timer.every(60000, cx => this.refresh(cx));
    // Native list renderers only report the range. I/O and search debouncing
    // run outside layout, including scrollbar and keyboard scrolling.
    cx.timer.every(250, cx => {
      const data = this.sync();
      // Coming back to the panel, the window or a space reads its content again,
      // so nothing shown waits for a press. This tick only compares local state.
      const viewed = this.visible() && window().active !== false ? data.space ?? "" : null;
      if (viewed !== null && this.viewed !== undefined && viewed !== this.viewed) this.refresh(cx, true);
      this.viewed = viewed;
      if (this.searchDue && Date.now() >= this.searchDue) this.applySearch(cx);
      const form = this.data?.form;
      if (form?.parentDue && Date.now() >= form.parentDue) this.loadParents(this.data, cx);
      this.prefetch(cx);
    });
  }

  loadProjects(cx) {
    if (this.projectsLoading) return;
    this.projectsLoading = true; this.projectsError = null;
    cx.spawn(async cx => {
      try { this.projects = await this.cache.projects(); }
      catch (error) { this.projectsError = String(error); }
      finally { this.projectsLoading = false; cx.notify(); }
    });
  }

  // Shows the active space's state. Each space keeps its own form draft, opened item,
  // search text and filters, so switching away and back finds them as they were left.
  sync() {
    const all = spaces(), space = all.find(s => s.active)?.id;
    if (this.data && this.data.space === space) return this.data;
    if (this.data) {
      Object.assign(this.data, { query: this.search.value(), searchDue: this.searchDue });
      this.states.set(this.data.space, this.data);
    }
    for (const [id, data] of this.states) if (!all.some(s => s.id === id)) { this.releaseState(data); this.states.delete(id); }
    const data = this.states.get(space) ?? this.fresh(space, this.choices[space], "");
    this.states.delete(space);
    this.search.set_value(data.query ?? data.search); this.searchDue = data.searchDue ?? null;
    return this.data = data;
  }

  fresh(space, project, search = this.search.value().trim(), filters = {}) {
    return { space, project, search, filters, items: [], limit: 100, matched: 0, ...this.cache.data.lists[this.cache.key(project, search, filters)] };
  }

  select(project, cx) {
    this.choices[this.data.space] = project.identifier;
    localStorage.setItem("projects", JSON.stringify(this.choices));
    this.releaseFilters(this.data);
    this.data = this.fresh(this.data.space, project.identifier);
    this.scroll.scroll_to_item(0); this.load(this.data, cx); cx.notify();
  }

  applySearch(cx) {
    const data = this.data, search = this.search.value().trim();
    if (data?.form || data?.selected || data?.deleting) return;
    this.searchDue = null;
    if (!data || data.search === search) return;
    this.data = { ...this.fresh(data.space, data.project, search, data.filters), filtering: data.filtering };
    this.scroll.scroll_to_item(0); this.load(this.data, cx); cx.notify();
  }

  toggleFilters(data, cx) {
    if (!data.filtering) {
      data.filtering = { open: true, choices: Object.fromEntries([
        ["state", "Status", "All statuses"], ["priority", "Priority", "All priorities"], ["label", "Label", "All labels"],
      ].map(([name, label, all]) => [name, new Choice({ id: `${this.id}-filter-${name}`, label,
        value: data.filters[name] ?? "", options: [{ value: "", label: all }],
        onChange: (_value, cx) => this.applyFilters(cx),
      }, cx)])) };
      this.loadFilters(data, cx);
    } else data.filtering.open = !data.filtering.open;
    if (!data.filtering.open) for (const choice of Object.values(data.filtering.choices)) choice.open = false;
    cx.notify();
  }

  loadFilters(data, cx) {
    const filtering = data.filtering;
    if (filtering.loading) { filtering.reloadNeeded = true; return; }
    filtering.loading = true; filtering.error = null;
    cx.spawn(async cx => {
      try {
        const fields = await this.provider.filters(data.project);
        for (const [name, values] of [["state", fields.states], ["priority", fields.priorities], ["label", fields.labels]]) {
          const choice = filtering.choices[name];
          choice.setOptions([choice.options[0], ...values.map(value => ({ value, label: value }))]);
        }
      } catch (error) { filtering.error = String(error); }
      finally {
        filtering.loading = false;
        if (filtering.reloadNeeded && data.filtering === filtering) {
          filtering.reloadNeeded = false;
          this.loadFilters(data, cx);
        }
        cx.notify();
      }
    });
  }

  applyFilters(cx, clear = false) {
    const data = this.data, filtering = data.filtering;
    if (clear) for (const choice of Object.values(filtering.choices)) { choice.selected = ""; choice.open = false; }
    const filters = Object.fromEntries(Object.entries(filtering.choices).map(([name, choice]) => [name, choice.value()]).filter(([, value]) => value));
    this.searchDue = null;
    this.data = { ...this.fresh(data.space, data.project, this.search.value().trim(), filters), filtering };
    this.scroll.scroll_to_item(0); this.load(this.data, cx); cx.notify();
  }

  releaseFilters(data) {
    for (const choice of Object.values(data?.filtering?.choices ?? {})) choice.release();
  }

  visible(node = layout()) {
    if (!node || node.hidden) return false;
    if (node.content?.mod === this.id) return true;
    return (node.children ?? []).filter(child => node.type !== "stack" || child.id === node.active).some(child => this.visible(child));
  }

  // `invalidate` also drops the provider's read caches. An opened item then
  // marks its list stale, and going back reloads it.
  refresh(cx, invalidate = false) {
    const data = this.sync();
    if (!this.visible() || data.form || data.deleting) return;
    if (!data.project || data.choosing) this.loadProjects(cx);
    if (data.project && !(invalidate && data.selected)) this.load(data, cx, invalidate);
    if (data.selected) this.open(data.selected, data, cx, invalidate);
    cx.notify();
  }

  prefetch(cx) {
    const data = this.data;
    if (!data || data.loading || data.error || data.form || data.selected || data.items.length >= data.matched
      || data.visibleEnd === undefined || data.visibleEnd < data.items.length - 20 || !this.visible()) return;
    data.limit += 100; this.load(data, cx); cx.notify();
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
          if (data.filtering) this.loadFilters(data, cx);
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

  open(item, data, cx, refresh = false) {
    if (data.detailLoading && data.selected?.identifier === item.identifier) {
      if (refresh) {
        data.detailRefreshPending = true;
        if (this.provider.refresh) data.listStale = true;
      }
      return;
    }
    const selection = {}; data.selection = selection; data.selected = item;
    data.detail = this.cache.data.details[item.identifier] ?? null;
    data.detailError = null; data.detailLoading = true; data.detailRefreshPending = false;
    cx.spawn(async cx => {
      try {
        if (refresh && this.provider.refresh) { await this.provider.refresh(data.project); data.listStale = true; }
        const detail = await this.cache.get(item.identifier, item); if (data.selection === selection) data.detail = detail;
      }
      catch (error) { if (data.selection === selection) data.detailError = String(error); }
      finally {
        if (data.selection === selection) {
          data.detailLoading = false;
          if (data.detailRefreshPending && data.selected) {
            data.detailRefreshPending = false;
            this.open(data.selected, data, cx, true);
          }
        }
        cx.notify();
      }
    });
    this.loadComments(item, data, cx, selection); cx.notify();
  }

  loadComments(item, data, cx, selection = data.selection) {
    data.comments = this.cache.data.comments[item.identifier] ?? null;
    data.commentsError = null; data.commentsLoading = true;
    cx.spawn(async cx => {
      try { const comments = await this.cache.comments(item.identifier, item); if (data.selection === selection) data.comments = comments; }
      catch (error) { if (data.selection === selection) data.commentsError = String(error); }
      finally { if (data.selection === selection) data.commentsLoading = false; cx.notify(); }
    });
  }

  back(data, cx) {
    data.selection = null; data.selected = null; data.detail = null; data.comments = null;
    if (data.listStale) {
      data.listStale = false; this.load(data, cx);
      if (data.filtering) this.loadFilters(data, cx);
    }
    cx.notify();
  }

  startForm(data, item, cx, defaults = {}) {
    if (!this.provider.save || data.form || (item && data.detailLoading)) return;
    const choice = (name, label, value, options, extra = {}) => new Choice({ id: `${this.id}-${name}`, label, value, options, ...extra }, cx);
    const catalog = data.catalog ?? this.catalogs?.get(data.project)?.data ?? null;
    const formatOptions = (name, values, selected) => {
      const all = [...new Set([...(values ?? []), ...selected])];
      return all.map(value => this.formatFieldOption?.(name, value, catalog) ?? { value, label: value || (name === "state" ? "Default state" : name === "type" ? "No type" : value) });
    };
    const initialState = item?.state ?? defaults.state ?? "";
    const resolvedInitialType = item?.type ?? catalog?.typeDetails?.find(type => type.id === item?.type_id)?.name ?? null;
    const initialType = resolvedInitialType ?? defaults.type ?? "";
    const initialPriority = item?.priority ?? defaults.priority ?? this.provider.defaultPriority;
    const initialLabels = item?.labels ?? defaults.labels ?? [];
    const initialParent = item?.parent ?? defaults.parent ?? "";
    const cachedItems = this.cache.data.lists[data.project]?.items ?? data.items ?? [];
    const initialParents = cachedItems.length ? [{ value: "", label: "No parent" }, ...cachedItems
      .filter(row => row.identifier !== item?.identifier).slice(0, 100)
      .map(row => ({ value: row.identifier, label: `${row.reference ?? row.identifier} · ${row.title}` }))] : [];
    const form = data.form = { base: item,
      unresolvedType: Boolean(item && !resolvedInitialType && item.type_id), typeTouched: false,
      inputs: {
      title: InputState.new({ value: item?.title ?? "" }), description: TextareaState.new({ value: item?.description ?? "" }),
    }, choices: {
      state: choice("state", "State", initialState, formatOptions("state", catalog?.states, [initialState])),
      ...(this.provider.supportsTypes ? {
        type: choice("type", "Type", initialType, formatOptions("type", ["", ...(catalog?.types ?? [])], [initialType]), {
          onChange: () => { form.typeTouched = true; },
        }),
      } : {}),
      priority: choice("priority", "Priority", initialPriority, formatOptions("priority", catalog?.priorities, [initialPriority])),
      labels: choice("labels", "Labels", initialLabels, formatOptions("labels", catalog?.labels, initialLabels), { multiple: true }),
      parent: choice("parent", "Parent work item", initialParent, initialParents, { onSearch: (_query, cx) => {
        form.parentRequest = null; form.parentDue = Date.now() + 300; form.choices.parent.setOptions([]); cx.notify();
      } }),
    } };
    this.loadFields(data, cx); this.loadParents(data, cx);
    form.inputs.title.focus(); cx.notify();
  }

  loadFields(data, cx) {
    const form = data.form;
    if (form.fieldsLoading) return;
    form.fieldsLoading = true; form.fieldsError = null;
    cx.spawn(async cx => {
      try {
        const fields = await this.provider.fields(data.project);
        if (data.form !== form) return;
        if (form.choices.type && form.unresolvedType && !form.typeTouched) {
          const resolved = fields.typeDetails?.find(type => type.id === form.base?.type_id)?.name;
          if (resolved) {
            form.choices.type.selected = resolved;
            form.unresolvedType = false;
          }
        }
        for (const [name, values] of [
          ["state", fields.states],
          ...(form.choices.type ? [["type", ["", ...(fields.types ?? [])]]] : []),
          ["priority", fields.priorities],
          ["labels", fields.labels],
        ]) {
          const current = form.choices[name].value(), selected = Array.isArray(current) ? current : [current];
          const all = [...new Set([...values, ...selected])];
          form.choices[name].setOptions(all.map(value => this.formatFieldOption?.(name, value, fields) ?? { value, label: value || (name === "type" ? "No type" : "Default state") }));
        }
      } catch (error) { if (data.form === form) form.fieldsError = String(error); }
      finally { form.fieldsLoading = false; cx.notify(); }
    });
  }

  loadParents(data, cx) {
    const form = data.form, search = form.choices.parent.input.value().trim();
    form.parentDue = null; const request = {}; form.parentRequest = request; form.parentError = null;
    cx.spawn(async cx => {
      try {
        const result = await this.provider.list(data.project, 100, search);
        if (data.form !== form || form.parentRequest !== request) return;
        form.choices.parent.setOptions([{ value: "", label: "No parent" }, ...result.items
          .filter(item => item.identifier !== form.base?.identifier)
          .map(item => ({ value: item.identifier, label: `${item.reference ?? item.identifier} · ${item.title}` }))]);
      } catch (error) { if (data.form === form && form.parentRequest === request) form.parentError = String(error); }
      finally { cx.notify(); }
    });
  }

  closeForm(data) {
    for (const field of [...Object.values(data.form.inputs), ...Object.values(data.form.choices)]) field.release();
    data.form = null;
  }

  saveItem(data, cx) {
    const form = data.form;
    if (!form || form.busy) return;
    const fields = { title: form.inputs.title.value().trim(), description: form.inputs.description.value(),
      ...Object.fromEntries(Object.entries(form.choices).map(([name, choice]) => [name, choice.value()])) };
    if (form.unresolvedType && !form.typeTouched) delete fields.type;
    fields.parent ||= null;
    if (!fields.title) { form.error = "A title is required."; cx.notify(); return; }
    form.busy = true; form.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const { item, warning } = await this.provider.save(data.project, form.base, fields);
        this.cache.remember(data.project, item, !form.base);
        if (!data.search && !hasActiveFilters(data.filters)) Object.assign(data, this.cache.data.lists[data.project]);
        else this.load(data, cx);
        data.selected = item; data.detail = item; data.detailError = null; data.notice = warning;
        data.selection = {}; this.loadComments(item, data, cx); this.closeForm(data);
        notify({ title: `${form.base ? "Updated" : "Created"} ${item.identifier}`, body: warning, level: warning ? "warning" : "success" });
      } catch (error) { form.error = String(error); }
      finally { form.busy = false; cx.notify(); }
    });
  }

  deleteItem(data, cx) {
    const deletion = data.deleting;
    if (!deletion || deletion.busy) return;
    deletion.busy = true; deletion.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        await this.provider.remove(deletion.item);
        this.cache.remove(data.project, deletion.item.identifier);
        if (!data.search && !hasActiveFilters(data.filters)) Object.assign(data, this.cache.data.lists[data.project]);
        else { data.items = data.items.filter(item => item.identifier !== deletion.item.identifier); data.matched--; this.load(data, cx); }
        data.deleting = null; this.back(data, cx);
        notify({ title: `Deleted ${deletion.item.identifier}`, level: "success" });
      } catch (error) { deletion.error = String(error); }
      finally { deletion.busy = false; cx.notify(); }
    });
  }

  formView(data, t) {
    const form = data.form;
    const labeled = (label, control) => v_flex().gap(6).child(text(label, t, "label")).child(control);
    const retry = (suffix, label, action) => h_flex().flex_none().child(button(`${this.id}-${suffix}`, label, action, t));
    return v_flex().flex_1().min_h(0)
      .child(header(t).child(text(form.base ? `Edit ${form.base.reference ?? form.base.identifier}` : `New work item · ${data.project}`, t, "label").flex_1().min_w(0).truncate()))
      .child(v_flex().id(`${this.id}-form`).flex_1().min_h(0).overflow_y_scrollbar().px(metrics.inset).pb(metrics.inset).gap(14)
        .child(labeled("Title", field(t).child(Input.new(form.inputs.title)
          .accessibility_label("Title").size_full())))
        .children(Object.values(form.choices).map(choice => labeled(choice.label, choice.render(t))))
        .when(form.fieldsLoading, el => el.child(skeleton(t).px(0)))
        .when(Boolean(form.fieldsError), el => el.child(message(form.fieldsError, t, { error: true }).px(0))
          .child(retry("fields-retry", "Retry field choices", (_e, cx) => this.loadFields(data, cx))))
        .when(Boolean(form.parentError), el => el.child(message(`Could not load parent suggestions. Enter an exact identifier or retry: ${form.parentError}`, t, { error: true }).px(0))
          .child(retry("parents-retry", "Retry parent suggestions", (_e, cx) => this.loadParents(data, cx))))
        // Display Markdown punctuation with the configured code font.
        .child(labeled("Description (Markdown)", field(t, { height: 160 })
          .child(Textarea.new(form.inputs.description)
            .font_family(settings().font_family)
            .accessibility_label("Description (Markdown)").size_full())))
        .when(Boolean(form.error), el => el.child(message(form.error, t, { error: true }).px(0))))
      .child(toolbar(t).justify_end()
        .child(button(`${this.id}-form-cancel`, "Cancel", (_e, cx) => { this.closeForm(data); cx.notify(); }, t, { disabled: form.busy }))
        .child(button(`${this.id}-form-save`, form.busy ? "Saving…" : "Save", (_e, cx) => this.saveItem(data, cx), t, { variant: "primary", disabled: form.busy })));
  }

  // One dim line: the reference, then what the item is, with an urgent priority in color.
  metadata(item, t, reference = true) {
    const rawPriority = item.priority;
    const numPriority = rawPriority !== null && rawPriority !== undefined && rawPriority !== "" && !Number.isNaN(Number(rawPriority)) ? Number(rawPriority) : null;
    const priority = numPriority !== null ? (numPriority > 0 ? numPriority.toFixed(1) : null) : (rawPriority && rawPriority !== "none" ? String(rawPriority) : null);
    const priorityTint = numPriority !== null
      ? (numPriority >= 6.7 ? t.ansi1 : numPriority >= 3.4 ? t.ansi3 : null)
      : (["urgent", "high"].includes(priority) ? t.ansi1 : priority === "medium" ? t.ansi3 : null);
    const parts = [reference ? [item.reference ?? item.identifier] : null, item.state ? [item.state] : null,
      priority ? [priority, priorityTint] : null,
      ...[item.type, item.assignee, ...(item.labels ?? [])].filter(Boolean).map(label => [label])].filter(Boolean);
    return h_flex().min_w(0).gap(5).items_center().overflow_hidden().text_size(11.5).line_height("17px").text_color(t.dim)
      .children(parts.flatMap(([label, color], index) => [
        ...(index ? [div().flex_none().child("·")] : []),
        div().flex_none().when(Boolean(color), el => el.text_color(color)).child(label)]));
  }

  row(item, t) {
    return row(t, { height: metrics.item }).id(`${this.id}-${item.identifier}`).flex_col().items_stretch().justify_center().gap(2)
      .child(text(item.title, t).truncate())
      .child(this.metadata(item, t));
  }

  detailView(data, t) {
    const item = data.detail ?? data.selected, id = this.id, structured = Boolean(this.provider.filters);
    const retry = (suffix, action) => h_flex().flex_none().child(button(`${id}-${suffix}`, "Retry", action, t));
    const properties = [["Status", item.state], ["Priority", item.priority], ["Type", item.type],
      ["Assignee", item.assignee], ["Labels", item.labels?.join(", ")], ["Parent", item.parent]].filter(([, value]) => value);
    return v_flex().flex_1().min_h(0)
      .when(Boolean(data.deleting), el => el.child(card(t).m(metrics.gutter)
        .child(text(`Permanently delete ${data.deleting.item.identifier}, “${data.deleting.item.title}”? This cannot be undone.`, t))
        .when(Boolean(data.deleting.error), el => el.child(message(data.deleting.error, t, { error: true }).p(0)))
        .child(h_flex().gap(metrics.gap)
          .child(button(`${id}-delete-cancel`, "Cancel", (_e, cx) => { data.deleting = null; cx.notify(); }, t, { variant: "ghost", disabled: data.deleting.busy }))
          .child(button(`${id}-delete-confirm`, data.deleting.busy ? "Deleting…" : "Delete permanently", (_e, cx) => this.deleteItem(data, cx), t,
            { variant: "danger", disabled: data.deleting.busy }).bg(t.background)))))
      .child(v_flex().id(`${id}-detail`).flex_1().min_h(0).overflow_y_scrollbar().px(metrics.inset).pb(24)
        .child(v_flex().w_full().gap(16).max_w(760)
        .when(structured, el => el.child(v_flex().id(`${id}-detail-header`).gap(4).pt(4)
          .child(text(item.reference ?? item.identifier, t, "meta"))
          .child(text(item.title, t, "detail"))))
        .when(!structured, el => el
          .child(v_flex().gap(4).pt(4)
            .child(text(item.title, t, "detail")).child(this.metadata(item, t).flex_wrap()))
          .when(Boolean(item.parent), el => el.child(text(`Parent: ${item.parent}`, t, "meta"))))
        .when(structured && properties.length > 0, el => el.child(card(t).id(`${id}-properties`)
          .children(properties.map(([label, value]) => h_flex().gap(12).items_start().text_size(13)
            .child(div().w(72).flex_none().text_color(t.dim).child(label))
            .child(div().flex_1().min_w(0).text_color(t.foreground).child(value))))))
        .when(data.detailLoading && !data.detail, el => el.child(skeleton(t).px(0)))
        .when(Boolean(data.detailError), el => el.child(message(data.detailError, t, { error: true }).px(0)).child(retry("item-retry", (_e, cx) => this.open(data.selected, data, cx))))
        .when(Boolean(data.notice), el => el.child(message(data.notice, t).px(0)))
        .when(Boolean(data.detail), el => el.child(v_flex().id(`${id}-description`).gap(6)
          .when(structured, el => el.child(text("Description", t, "label")))
          .child(TextView.markdown(`${id}-description-${item.identifier}`, data.detail.description || "_No description_").selectable(true).w_full())))
        .child(text("Comments", t, "label").pt(8))
        .when(data.commentsLoading && !data.comments?.length, el => el.child(skeleton(t).px(0)))
        .when(Boolean(data.commentsError), el => el.child(message(data.commentsError, t, { error: true }).px(0)).child(retry("comments-retry", (_e, cx) => this.loadComments(data.selected, data, cx))))
        .when(!data.commentsLoading && !data.commentsError && !data.comments?.length, el => el.child(message("No comments", t).p(0)))
        .children((data.comments ?? []).map(comment => v_flex().flex_none().gap(4)
          .child(text([comment.author || "Unknown author", comment.created_at ? new Date(comment.created_at).toLocaleString() : ""].filter(Boolean).join(" · "), t, "meta"))
          .child(TextView.markdown(`${id}-comment-${comment.id}`, comment.body).selectable(true).w_full())))));
  }

  render(cx) {
    const t = theme(), id = this.id, data = this.sync();
    if (data.project && !data.attempted) {
      const viewed = this.visible() && window().active !== false ? data.space ?? "" : null;
      const returning = viewed !== null && this.viewed !== undefined && viewed !== this.viewed;
      if (returning) this.viewed = viewed;
      this.load(data, cx, returning);
    }
    const project = this.projects.find(p => p.identifier === data.project), picker = data.choosing || !data.project;
    const refreshing = picker ? this.projectsLoading : data.selected ? data.detailLoading : data.loading;
    const retry = (suffix, action) => toolbar(t).pt(0).child(button(`${id}-${suffix}`, "Retry", action, t));
    const detail = !picker && Boolean(data.selected), listing = !picker && !data.form && !data.selected, filtered = hasActiveFilters(data.filters);
    return panel(id, t)
      // The project is this panel's heading, as the side-panel switch already names the service.
      .when(!data.form && !data.deleting, el => el.child(header(t).pl(metrics.gutter)
        .when(detail, el => el.child(button(`${id}-back`, h_flex().gap(4).items_center().child(icon("back", 11)).child(this.provider.itemsLabel),
          (_e, cx) => this.back(data, cx), t, { variant: "ghost" }).px(6).text_size(11.5).text_color(t.dim)))
        .when(!detail, el => el.child(button(`${id}-project`, h_flex().min_w(0).gap(4).items_center()
          .child(div().min_w(0).truncate().child(project?.name ?? data.project ?? "Choose project")).child(icon(picker ? "right" : "down", 11)), (_e, cx) => {
          data.choosing = !picker; if (!this.projects.length && !this.projectsLoading) this.loadProjects(cx); cx.notify();
        }, t, { variant: "ghost" }).px(6).flex_shrink(1).min_w(0).text_size(11.5).text_color(t.dim).accessibility_label(`${this.provider.title} project`)))
        .child(div().flex_1().min_w(0))
        .when(listing && Boolean(this.provider.filters), el => el.child(iconButton(`${id}-filters`, icon("filter"),
          filtered ? `Filter · ${Object.keys(data.filters).length}` : "Filter", (_e, cx) => this.toggleFilters(data, cx), t,
          { selected: Boolean(data.filtering?.open) || filtered })))
        .when(listing && Boolean(this.provider.save), el => el.child(iconButton(`${id}-new`, icon("plus"), "New work item", (_e, cx) => this.startForm(data, null, cx), t)))
        .when(detail && Boolean(data.detail) && !data.detailLoading && Boolean(this.provider.save), el => el
          .child(iconButton(`${id}-edit`, icon("edit"), "Edit", (_e, cx) => this.startForm(data, data.detail, cx), t))
          .child(iconButton(`${id}-delete`, icon("trash"), "Delete", (_e, cx) => { data.deleting = { item: data.detail }; cx.notify(); }, t, { variant: "danger" })))
        .when(refreshing, el => el.child(h_flex().id(`${id}-refreshing`).size(metrics.control).flex_none().items_center().justify_center().child(icon("spinner"))))))
      .when(Boolean(data.form), el => el.child(this.formView(data, t)))
      .when(picker && !data.form, el => el.child(v_flex().id(`${id}-projects`).flex_1().min_h(0).overflow_y_scrollbar().px(metrics.gutter).pb(metrics.gutter)
        .when(this.projectsLoading && !this.projects.length, el => el.child(skeleton(t).px(metrics.gutter)))
        .when(Boolean(this.projectsError), el => el.child(message(this.projectsError, t, { error: true }).px(metrics.gutter)).child(retry("projects-retry", (_e, cx) => { this.loadProjects(cx); cx.notify(); }).px(metrics.gutter)))
        .when(!this.projectsLoading && !this.projectsError && !this.projects.length, el => el.child(message(`No ${this.provider.title} projects`, t).px(metrics.gutter)))
        .children(this.projects.map(p => button(`project-${p.identifier}`, h_flex().w_full().min_w(0).gap(9).items_center()
          .child(avatar(p.name))
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_normal().text_color(t.foreground).child(p.name))
          .child(text(p.code ?? p.identifier, t, "meta").flex_none()), (_e, cx) => this.select(p, cx), t,
          { variant: "ghost", selected: p.identifier === data.project })
          .h(metrics.row).px(8).rounded(8).justify_start().accessibility_label(p.name)))))
      .when(detail && !data.form, el => el.child(this.detailView(data, t)))
      .when(listing, el => el
        .child(field(t).flex_none().mx(metrics.gutter).mb(4)
          .child(div().flex_none().text_color(t.dim).child(icon("search")))
          .child(Input.new(this.search).id(`${id}-search`).accessibility_label(`Search ${this.provider.itemsLabel.toLowerCase()}`).flex_1())
          .when(Boolean(this.search.value()), el => el.child(iconButton(`${id}-search-clear`, icon("close", 12), "Clear search", (_e, cx) => { this.search.set_value(""); this.applySearch(cx); }, t, { compact: true }))))
        .when(Boolean(data.filtering?.open), el => el.child(card(t).id(`${id}-filters-panel`).mx(metrics.gutter).my(4).gap(8)
          .children(Object.values(data.filtering.choices).map(choice => h_flex().gap(8).items_center()
            .child(text(choice.label, t, "meta").w(60).flex_none())
            .child(div().flex_1().min_w(0).child(choice.render(t, t.background)))))
          .when(data.filtering.loading, el => el.child(skeleton(t).px(0)))
          .when(Boolean(data.filtering.error), el => el.child(message(data.filtering.error, t, { error: true }).px(0))
            .child(h_flex().child(button(`${id}-filters-retry`, "Retry filters", (_e, cx) => this.loadFilters(data, cx), t).bg(t.background))))
          .when(filtered, el => el.child(h_flex().child(button(`${id}-filters-clear`, "Clear filters", (_e, cx) => this.applyFilters(cx, true), t).bg(t.background))))))
        .child(text(`${data.items.length} of ${data.matched} ${this.provider.itemsLabel.toLowerCase()}`, t, "label").flex_none().px(metrics.inset).pt(8).pb(4).truncate())
        .when(Boolean(data.error), el => el.child(message(data.error, t, { error: true })).child(retry("list-retry", (_e, cx) => { this.load(data, cx); cx.notify(); })))
        .when(!data.loading && !data.error && !data.items.length, el => el.child(message(data.search || filtered ? "No matching work items" : `No ${this.provider.itemsLabel.toLowerCase()} in this project`, t)))
        .when(data.loading && !data.items.length, el => el.child(skeleton(t)))
        .child(div().relative().flex_1().min_h(0).px(metrics.gutter)
          .child(v_virtual_list(`${id}-items`, data.items.length, metrics.item, i => data.items[i].identifier,
            range => { data.visibleEnd = range.end; return data.items.slice(range.start, range.end).map(item => this.row(item, t)); }).size_full().track_scroll(this.scroll)
            .on_item_click((key, cx) => { const item = data.items.find(item => item.identifier === key); if (item) this.open(item, data, cx); }))
          .child(Scrollbar.vertical(`${id}-items`).absolute().inset_0())));
  }

  releaseState(data) {
    // A saving form is released when its save settles.
    if (data?.form && !data.form.busy) this.closeForm(data);
    this.releaseFilters(data);
  }

  close() {
    for (const data of [this.data, ...this.states.values()]) this.releaseState(data);
    this.search.release(); this.scroll.release();
  }
}
