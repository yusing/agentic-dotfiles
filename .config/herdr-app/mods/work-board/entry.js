import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { spaces, exec, theme, nextCommand, layout, props, watchFolder, notify } from "herdr";
import { text, button, iconButton, icon, field, panel, header, message, metrics, skeleton } from "../../lib/ui.js";
import { parseSnapshot } from "../../../../.local/lib/agent-work/contract.ts";
import { sidePanelShows } from "../../lib/layout.js";
import {
  STATUS_LABELS, STATUS_ORDER, base, countStatuses, dedupeTasks, filterTasks, ownerColor, statusColor, statusMark, workIcon,
} from "./visuals.js";
import {
  foldButton, renderGroupedSection, renderProjectGroup, renderSection, renderStatusBar, renderTaskDetail,
} from "./views.js";

const shown = () => sidePanelShows(layout(), "work");
// The source's watcher answers on a change or after about 60 seconds.
const WATCH_TIMEOUT = 90000;
// A watcher answering this fast with nothing new cannot wait on the source.
const FAST_REPLY = 2000;
// A local source rereads at least this often: on Linux, Herdr's folder watch skips Git-ignored folders.
const LOCAL_RESCAN = 60000;
const LOCAL_READ_TIMEOUT = 10000;
const PREFS_KEY = "work-board-prefs";

function loadPrefs() {
  try {
    if (typeof localStorage === "undefined") return {};
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") || {};
  } catch { return {}; }
}

function savePrefs(prefs) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch { /* ignore storage errors */ }
}

export default class WorkBoard extends View {
  init(_props, cx) {
    const saved = loadPrefs();
    // A previous watch can live for a minute. Reserve independent capacity for
    // the first snapshot on a remote source and a one-shot local read.
    this.watches = new Set();
    this.snapshots = new Set();
    this.tasks = [];
    this.completed = new Set();
    this.expanded = new Set();
    this.collapsedProjects = new Set();
    this.collapsedGroups = new Set(["status:done"]);
    this.showDismissed = false;
    this.closed = false;
    this.groupBy = ["project", "status", "owner"].includes(saved.groupBy) ? saved.groupBy : "project";
    this.hideIdle = Boolean(saved.hideIdle);
    this.statusFilter = "all";
    this.ownerFilter = "all";
    this.selectedFile = null;
    this.focus = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search tasks, notes, outcomes…" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.refresh(cx);
    // Only a local visibility check: the source pushes changes through the pending watch.
    cx.timer.every(1000, cx => this.refresh(cx));
    cx.spawn(async cx => { while (!this.closed) { if (await nextCommand() === "focus") this.focus.focus(); } });
  }

  persistPrefs() {
    savePrefs({ groupBy: this.groupBy, hideIdle: this.hideIdle });
  }

  location() {
    // Layout props reach a mod through props(), not init().
    const options = props() ?? {};
    const space = spaces().find(s => s.active);
    const on = Object.hasOwn(options, "source") ? options.source : space?.machine ?? null;
    const project = options.project ?? null;
    if ((typeof on !== "string" && on !== null) || (project !== null && (typeof project !== "string" || !project))) {
      return { error: "Source must be a machine name or null; project is an optional absolute source directory." };
    }
    return { on: on || null, project };
  }

  refresh(cx) {
    const location = this.location(), key = JSON.stringify(location);
    if (key !== this.context?.key) {
      this.context = { ...location, key, revision: 0, pending: new Set(), token: "", dir: null, failures: 0, retryAt: 0, waitNext: false, watchFailed: false };
      this.tasks = []; this.loaded = false; this.error = null;
      this.completed = new Set(); this.expanded = new Set(); this.collapsedProjects = new Set();
      this.showDismissed = false; this.actionError = null; this.selectedFile = null;
      this.statusFilter = "all"; this.ownerFilter = "all";
      this.loading = false;
    }
    const context = this.context;
    if (location.error || this.loading || this.closed) return;
    // Changes made while hidden are read at once when the pane shows again.
    if (!shown()) { context.waitNext = false; return; }
    if (Date.now() < context.retryAt) return;
    // A source on this machine needs no waiting process: Herdr's folder watch wakes a one-shot read.
    const local = context.on === null && !context.watchFailed;
    const watch = !local && context.token;
    const active = watch ? this.watches : this.snapshots;
    const slot = watch ? context.on : Boolean(context.on);
    // The completing call retries the visible context. Revisit a source with
    // a fresh snapshot, but keep at most one long poll on each of two sources.
    if (active.has(slot) || active.size >= 2) return;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        if (local && context.waitNext && context.dir) await this.waitLocal(context, cx);
        if (!this.current(context) || !shown()) return;
        const revision = context.revision, started = Date.now();
        active.add(slot);
        let result;
        try {
          result = await exec("agent-work-watch", local ? ["--timeout", "0"] : ["--after", context.token],
            { on: context.on, timeout: local ? LOCAL_READ_TIMEOUT : WATCH_TIMEOUT });
        } finally { active.delete(slot); }
        if (result.code !== 0) throw new Error(result.stderr || `Command exited ${result.code}`);
        const snapshot = parseSnapshot(JSON.parse(result.stdout));
        if (!this.current(context)) return;
        if (!local && snapshot.token === context.token && Date.now() - started < FAST_REPLY) throw new Error("The source watcher returned without waiting");
        // A dismissal during this read makes its snapshot stale; keep the old token so the next read answers at once.
        if (revision !== context.revision) { context.waitNext = false; return; }
        const previous = new Map(this.tasks.map(task => [task.file, task]));
        // A malformed write keeps the last good copy of that task, flagged.
        this.tasks = snapshot.tasks.map(task => task.problem && previous.has(task.file)
          ? { ...previous.get(task.file), problem: task.problem, updated: task.updated, dismissed: task.dismissed } : task);
        context.token = snapshot.token; context.dir = snapshot.dir; context.failures = 0; context.waitNext = true;
        this.loaded = true; this.error = null;
      } catch (e) {
        if (this.current(context)) {
          this.error = String(e);
          context.waitNext = false;
          context.failures++;
          context.retryAt = Date.now() + Math.min(60000, 2000 * 2 ** (context.failures - 1));
        }
      } finally {
        if (this.context === context) this.loading = false;
        if (!this.closed) { cx.notify(); this.refresh(cx); }
      }
    });
  }

  async waitLocal(context, cx) {
    try {
      await Promise.race([watchFolder(context.dir), new Promise(resolve => cx.timer.after(LOCAL_RESCAN, () => resolve()))]);
    } catch {
      // Without a folder watch, wait on the source watcher like a remote source.
      context.watchFailed = true;
    }
  }

  current(context) {
    return !this.closed && this.context === context && JSON.stringify(this.location()) === context.key;
  }

  close() {
    this.closed = true;
    this.search?.release?.();
    this.focus?.release?.();
  }

  visibility(task, dismissed, cx) {
    const context = this.context, key = task.file;
    if (!this.current(context) || context.pending.has(key) || !context.dir) return;
    const previousDismissed = task.dismissed;
    context.pending.add(key); context.revision++; this.actionError = null;
    this.tasks = this.tasks.map(item => item.file === task.file ? { ...item, dismissed } : item);
    cx.notify();
    const marker = `${context.dir}/dismissed/${task.file}.json`;
    cx.spawn(async cx => {
      try {
        const result = await exec(dismissed ? "touch" : "rm", dismissed ? [marker] : ["-f", marker], { on: context.on, timeout: 10000 });
        if (result.code !== 0) throw new Error(result.stderr || `Command exited ${result.code}`);
      } catch (e) {
        if (this.current(context)) {
          this.tasks = this.tasks.map(item => item.file === task.file ? { ...item, dismissed: previousDismissed } : item);
          this.actionError = `Cannot ${dismissed ? "dismiss" : "restore"} ${task.title}: ${e}`;
        }
      } finally {
        context.pending.delete(key);
        if (this.current(context)) cx.notify();
      }
    });
  }

  copyValue(value, label, cx) {
    if (!value) return;
    cx.write_to_clipboard?.(value);
    notify?.({ title: `Copied ${label}`, level: "info" });
  }

  setGroupBy(mode, cx) {
    this.groupBy = mode;
    this.persistPrefs();
    cx.notify();
  }

  toggleHideIdle(cx) {
    this.hideIdle = !this.hideIdle;
    this.persistPrefs();
    cx.notify();
  }

  resetFilters(cx) {
    this.statusFilter = "all";
    this.ownerFilter = "all";
    this.hideIdle = false;
    this.search.set_value("");
    this.persistPrefs();
    cx.notify();
  }

  render(cx) {
    const t = theme(), location = this.location(), matching = JSON.stringify(location) === this.context?.key;
    const source = `${location.on || "This machine"} · ${location.project || "All projects"}`;
    const deduped = this.loaded && matching ? dedupeTasks(this.tasks, location.project) : [];
    const selectedTask = this.selectedFile ? deduped.find(task => task.file === this.selectedFile) ?? null : null;
    if (this.selectedFile && !selectedTask && this.loaded) this.selectedFile = null;

    const dotColor = this.error ? statusColor("blocked", t) : this.loaded ? statusColor("done", t) : t.dim;
    const root = panel("work-board", t).track_focus(this.focus)
      .child(header(t).pl(metrics.gutter)
        .when(Boolean(selectedTask), el => el
          .child(button("work-detail-back", h_flex().gap(4).items_center().child(icon("back", 11)).child("Work"),
            (_e, cx) => { this.selectedFile = null; cx.notify(); }, t, { variant: "ghost" }).px(6).text_size(11.5).text_color(t.dim))
          .child(div().flex_1().min_w(0))
          .child(iconButton("work-detail-copy-title", workIcon("copy", 13), "Copy task title",
            (_e, cx) => this.copyValue(selectedTask.title, "task title", cx), t)))
        .when(!selectedTask, el => el
          .child(h_flex().flex_1().min_w(0).gap(6).items_center().pl(4)
            .child(div().size(7).rounded(4).flex_none().bg(dotColor))
            .child(text(source, t, "label").flex_1().min_w(0).truncate().tooltip(source)))
          .child(iconButton("work-mode-project", icon("folder", 13), "Group by project",
            (_e, cx) => this.setGroupBy("project", cx), t, { selected: this.groupBy === "project" }))
          .child(iconButton("work-mode-status", workIcon("layers", 13), "Group by status",
            (_e, cx) => this.setGroupBy("status", cx), t, { selected: this.groupBy === "status" }))
          .child(iconButton("work-mode-owner", workIcon("rows", 13), "Group by client",
            (_e, cx) => this.setGroupBy("owner", cx), t, { selected: this.groupBy === "owner" }))
          .child(iconButton("work-toggle-idle", workIcon("clock", 13),
            this.hideIdle ? "Showing fresh work (click to include idle >24h)" : "Hide idle tasks (>24h)",
            (_e, cx) => this.toggleHideIdle(cx), t, { selected: this.hideIdle }))
          .when(this.loading && !this.loaded, el => el.child(h_flex().size(metrics.control).flex_none().items_center().justify_center().child(icon("spinner"))))));

    if (location.error) return root.child(message(location.error, t, { error: true }));
    if (!matching) return root.child(message("Source changed. Waiting for the next update.", t));
    if (this.error) root.child(message(`${this.loaded ? "Showing last received work. " : ""}Cannot read source work: ${this.error}. Check the connection and agent-work-watch installation on the source. Retrying while this panel is open.`, t, { error: true }));
    if (this.actionError) root.child(message(this.actionError, t, { error: true }));
    if (!this.loaded) return this.error ? root : root.child(skeleton(t));

    if (selectedTask) {
      return root.child(renderTaskDetail({
        task: selectedTask, t, pending: this.context.pending,
        onCopy: (value, label, cx) => this.copyValue(value, label, cx),
        onVisibility: (task, dismissed, cx) => this.visibility(task, dismissed, cx),
      }));
    }

    if (!deduped.length) {
      return root.child(message("No work recorded. Agents write task files under ~/.local/state/agent-work on the source.", t));
    }

    const activeTasks = deduped.filter(task => !task.dismissed);
    const dismissed = deduped.filter(task => task.dismissed);
    const counts = countStatuses(activeTasks);
    const owners = [...new Set(activeTasks.map(task => task.owner || "Unassigned"))].sort();
    const query = this.search.value();
    const filtered = filterTasks(activeTasks, { query, status: this.statusFilter, owner: this.ownerFilter, hideIdle: this.hideIdle });
    const hasFilter = Boolean(query.trim()) || this.statusFilter !== "all" || this.ownerFilter !== "all" || this.hideIdle;

    const cardProps = {
      expanded: this.expanded,
      pending: this.context.pending,
      onOpen: (task, cx) => { this.selectedFile = task.file; cx.notify(); },
      onToggleLines: (file, cx) => {
        if (this.expanded.has(file)) this.expanded.delete(file); else this.expanded.add(file);
        cx.notify();
      },
      onVisibility: (task, dismissed, cx) => this.visibility(task, dismissed, cx),
    };

    const byUpdate = (a, b) => b.updated - a.updated || a.file.localeCompare(b.file);
    const outline = v_flex().px(metrics.gutter).pb(metrics.gutter).gap(10);

    if (this.groupBy === "project") {
      const groups = new Map();
      for (const task of filtered) {
        if (!groups.has(task.project)) groups.set(task.project, []);
        groups.get(task.project).push(task);
      }
      // Directories with work under Now come first; each tier puts the latest update first.
      const rank = list => ({ now: list.some(task => task.status === "active" || task.status === "blocked"), updated: Math.max(...list.map(task => task.updated)) });
      const ordered = [...groups.entries()].map(([project, list]) => ({ project, list, ...rank(list) }))
        .sort((a, b) => b.now - a.now || b.updated - a.updated || (a.project || "").localeCompare(b.project || ""));
      outline.children(ordered.map(({ project, list }) => renderProjectGroup({
        project, tasks: list, t,
        collapsed: this.collapsedProjects.has(project),
        completedOpen: this.completed.has(project),
        forceShowDone: this.statusFilter === "done" || Boolean(query.trim()),
        cardProps,
        onToggleProject: (proj, cx) => {
          if (this.collapsedProjects.has(proj)) this.collapsedProjects.delete(proj); else this.collapsedProjects.add(proj);
          cx.notify();
        },
        onToggleCompleted: (proj, cx) => {
          if (this.completed.has(proj)) this.completed.delete(proj); else this.completed.add(proj);
          cx.notify();
        },
      })));
    } else if (this.groupBy === "status") {
      for (const status of STATUS_ORDER) {
        const list = filtered.filter(task => task.status === status).sort(byUpdate);
        if (!list.length) continue;
        const gKey = `status:${status}`;
        const collapsed = this.statusFilter === status ? false : this.collapsedGroups.has(gKey);
        outline.child(renderGroupedSection({
          groupKey: gKey,
          label: STATUS_LABELS[status],
          color: statusColor(status, t),
          prefix: th => statusMark(status, th, 13),
          tasks: list, t, collapsed, cardProps,
          onToggle: (k, cx) => {
            if (this.collapsedGroups.has(k)) this.collapsedGroups.delete(k); else this.collapsedGroups.add(k);
            cx.notify();
          },
        }));
      }
    } else {
      const byOwner = new Map();
      for (const task of filtered) {
        const owner = task.owner || "Unassigned";
        if (!byOwner.has(owner)) byOwner.set(owner, []);
        byOwner.get(owner).push(task);
      }
      const statusRank = { blocked: 0, active: 1, pending: 2, done: 3 };
      const ordered = [...byOwner.entries()].map(([owner, list]) => ({
        owner,
        list: list.sort((a, b) => (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) || byUpdate(a, b)),
        now: list.some(task => task.status === "active" || task.status === "blocked"),
        updated: Math.max(...list.map(task => task.updated)),
      })).sort((a, b) => b.now - a.now || b.updated - a.updated || a.owner.localeCompare(b.owner));
      for (const { owner, list } of ordered) {
        const gKey = `owner:${owner}`;
        outline.child(renderGroupedSection({
          groupKey: gKey,
          label: owner,
          color: t.foreground,
          prefix: th => div().size(8).rounded(4).flex_none().bg(ownerColor(owner, th)),
          tasks: list, t, collapsed: this.collapsedGroups.has(gKey), cardProps,
          onToggle: (k, cx) => {
            if (this.collapsedGroups.has(k)) this.collapsedGroups.delete(k); else this.collapsedGroups.add(k);
            cx.notify();
          },
        }));
      }
    }

    if (!activeTasks.length) {
      outline.child(message("All work is dismissed", t).px(8));
    } else if (!filtered.length && hasFilter) {
      outline.child(v_flex().px(8).py(8).gap(8)
        .child(message("No matching work", t).p(0))
        .child(h_flex().child(button("work-reset-filters", "Reset filters", (_e, cx) => this.resetFilters(cx), t, { compact: true }))));
    }

    if (dismissed.length) {
      const hidden = v_flex().gap(6)
        .child(h_flex().h(28).px(2).items_center().child(foldButton("work-dismissed", "Dismissed", dismissed.length, this.showDismissed, (_e, cx) => {
          this.showDismissed = !this.showDismissed; cx.notify();
        }, t)));
      if (this.showDismissed) {
        for (const project of [...new Set(dismissed.map(task => task.project))].sort()) {
          hidden.child(renderSection(project ? base(project) : "Unknown directory", dismissed.filter(task => task.project === project), t, t.dim, cardProps));
        }
      }
      outline.child(hidden);
    }

    return root
      .child(field(t).flex_none().mx(metrics.gutter).mb(6)
        .child(div().flex_none().text_color(t.dim).child(icon("search")))
        .child(Input.new(this.search).id("work-search").accessibility_label("Search work").flex_1())
        .when(Boolean(query), el => el.child(iconButton("work-search-clear", icon("close", 12), "Clear search",
          (_e, cx) => { this.search.set_value(""); cx.notify(); }, t, { compact: true }))))
      .child(renderStatusBar({
        counts, activeStatus: this.statusFilter, owners, activeOwner: this.ownerFilter, t,
        onStatus: (status, cx) => {
          this.statusFilter = this.statusFilter === status && status !== "all" ? "all" : status;
          cx.notify();
        },
        onOwner: (owner, cx) => { this.ownerFilter = owner; cx.notify(); },
      }))
      .child(v_flex().id("work-outline").flex_1().min_w(0).min_h(0).overflow_y_scrollbar().child(outline));
  }
}
