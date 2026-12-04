import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { icon } from "../../lib/ui.js";

export const STALE_AFTER = 86400000;

const LUCIDE = "mods/2code/icons";
const STOCK = "mods/workspace-chrome";

export const WORK_ICONS = {
  copy: `${LUCIDE}/copy.svg`,
  clock: `${LUCIDE}/clock.svg`,
  rows: `${LUCIDE}/rows.svg`,
  columns: `${LUCIDE}/columns.svg`,
  layers: `${STOCK}/layers.svg`,
  checkCircle: `${STOCK}/circle-check.svg`,
};

export const STATUS_ORDER = ["blocked", "active", "pending", "done"];

export const STATUS_LABELS = {
  blocked: "Blocked",
  active: "Active",
  pending: "Pending",
  done: "Done",
};

export const GROUP_MODES = [
  { value: "project", label: "Project" },
  { value: "status", label: "Status" },
  { value: "owner", label: "Client" },
];

export function workIcon(name, size = 13) {
  return svg(WORK_ICONS[name]).size(size).flex_none();
}

export const base = path => path.replace(/\/+$/, "").split("/").pop() || path;

export function projectParts(path) {
  if (!path) return { label: "Unknown directory", parent: null, isWorktree: false, full: "Unknown directory" };
  const clean = path.replace(/\/+$/, "");
  const wt = clean.match(/^(.*)\/\.worktrees\/([^/]+)$/);
  if (wt) {
    return { label: wt[2], parent: base(wt[1]), isWorktree: true, full: clean };
  }
  return { label: base(clean), parent: null, isWorktree: false, full: clean };
}

export function formatAge(updated) {
  const elapsed = Math.max(0, Date.now() - updated);
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

export function isStale(task) {
  return task.status !== "done" && Math.max(0, Date.now() - task.updated) > STALE_AFTER;
}

export function statusColor(status, t) {
  if (status === "blocked") return t.blocked || t.ansi1 || "#ef4444";
  if (status === "active") return t.working || t.accent || "#3b82f6";
  if (status === "done") return t.ansi2 || "#46a758";
  return t.dim || "#8b949e";
}

export function ownerColor(owner, t) {
  const key = (owner || "").toLowerCase();
  if (key === "claude") return t.ansi3 || "#f59e0b";
  if (key === "codex") return t.ansi2 || "#22c55e";
  if (key === "devin") return t.ansi4 || "#3b82f6";
  return t.ansi5 || t.muted || "#a855f7";
}

// Status mark shared across cards, lines, summary pills, and detail view.
export function statusMark(status, t, size = 14) {
  const glyph = status === "done"
    ? div().text_color(statusColor("done", t)).child(icon("check", Math.max(10, size - 2)))
    : div().size(Math.max(6, Math.round(size / 2))).rounded(99)
      .when(status === "pending", el => el.border(1.5).border_color(t.dim))
      .when(status !== "pending", el => el.bg(statusColor(status, t)));
  return h_flex().w(size).h(size + 4).flex_none().items_center().justify_center().child(glyph);
}

export function lineProgress(lines = []) {
  let done = 0, active = 0, blocked = 0, pending = 0;
  for (const line of lines) {
    if (line.status === "done") done++;
    else if (line.status === "active") active++;
    else if (line.status === "blocked") blocked++;
    else pending++;
  }
  const total = lines.length;
  return { total, done, active, blocked, pending, percent: total ? Math.round((done / total) * 100) : 0 };
}

export function progressBar(lines, t, height = 4) {
  const p = lineProgress(lines);
  if (!p.total) return null;
  const bar = h_flex().w_full().h(height).rounded(height / 2).overflow_hidden().bg(t.background).gap(1);
  if (p.done) bar.child(div().h_full().w(0).flex_grow(p.done).bg(statusColor("done", t)));
  if (p.blocked) bar.child(div().h_full().w(0).flex_grow(p.blocked).bg(statusColor("blocked", t)));
  if (p.active) bar.child(div().h_full().w(0).flex_grow(p.active).bg(statusColor("active", t)));
  if (p.pending) bar.child(div().h_full().w(0).flex_grow(p.pending));
  return bar;
}

export function dedupeTasks(tasks, projectFilter = null) {
  // A session resuming a ledger copies its task file, so a client's latest task with a title in a
  // directory retires its older copies, even when the latest is dismissed.
  const identity = task => JSON.stringify([task.owner, task.project, task.title]);
  const latest = new Map();
  for (const task of tasks) {
    const kept = latest.get(identity(task));
    if (!kept || task.updated > kept.updated || (task.updated === kept.updated && task.file > kept.file)) {
      latest.set(identity(task), task);
    }
  }
  return tasks.filter(task => latest.get(identity(task)) === task && (!projectFilter || task.project === projectFilter));
}

export function countStatuses(tasks) {
  const counts = { all: 0, blocked: 0, active: 0, pending: 0, done: 0, idle: 0 };
  for (const task of tasks) {
    counts.all++;
    if (counts[task.status] !== undefined) counts[task.status]++;
    if (isStale(task)) counts.idle++;
  }
  return counts;
}

export function filterTasks(tasks, { query = "", status = "all", owner = "all", hideIdle = false } = {}) {
  const term = query.trim().toLowerCase();
  return tasks.filter(task => {
    if (status !== "all" && task.status !== status) return false;
    if (owner !== "all" && (task.owner || "Unassigned") !== owner) return false;
    if (hideIdle && isStale(task)) return false;
    if (!term) return true;
    return task.title.toLowerCase().includes(term)
      || task.note.toLowerCase().includes(term)
      || task.project.toLowerCase().includes(term)
      || task.owner.toLowerCase().includes(term)
      || task.file.toLowerCase().includes(term)
      || task.lines.some(line => line.id.toLowerCase().includes(term) || line.outcome.toLowerCase().includes(term));
  });
}
