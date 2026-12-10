import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { icon } from "../../lib/ui.js";

const PLANE_ICONS = "mods/plane/icons";
const LUCIDE = "mods/2code/icons";
const STOCK = "mods/workspace-chrome";

export const PLANE_ICON_PATHS = {
  "state-backlog": `${PLANE_ICONS}/state-backlog.svg`,
  "state-unstarted": `${PLANE_ICONS}/state-unstarted.svg`,
  "state-started": `${PLANE_ICONS}/state-started.svg`,
  "state-completed": `${PLANE_ICONS}/state-completed.svg`,
  "state-cancelled": `${PLANE_ICONS}/state-cancelled.svg`,
  "priority-urgent": `${PLANE_ICONS}/priority-urgent.svg`,
  "priority-high": `${PLANE_ICONS}/priority-high.svg`,
  "priority-medium": `${PLANE_ICONS}/priority-medium.svg`,
  "priority-low": `${PLANE_ICONS}/priority-low.svg`,
  "priority-none": `${PLANE_ICONS}/priority-none.svg`,
  "filter-plus": `${PLANE_ICONS}/filter-plus.svg`,
  sliders: `${PLANE_ICONS}/sliders.svg`,
  tag: `${PLANE_ICONS}/tag.svg`,
  sort: `${PLANE_ICONS}/sort.svg`,
  rows: `${LUCIDE}/rows.svg`,
  columns: `${LUCIDE}/columns.svg`,
  copy: `${LUCIDE}/copy.svg`,
  "external-link": `${LUCIDE}/external-link.svg`,
  layers: `${STOCK}/layers.svg`,
};

export const STATE_GROUPS = [
  { value: "unstarted", label: "Unstarted", color: "#8b949e" },
  { value: "backlog", label: "Backlog", color: "#60646c" },
  { value: "started", label: "Started", color: "#f59e0b" },
  { value: "completed", label: "Completed", color: "#46a758" },
  { value: "cancelled", label: "Canceled", color: "#9aa4bc" },
];

export const STATE_GROUP_WORKFLOW_ORDER = {
  backlog: 0, unstarted: 1, started: 2, completed: 3, cancelled: 4,
};

export const PRIORITY_PRESETS = ["10.0", "7.5", "5.0", "2.5", "0.0"];

export function normalizePriority(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.min(10, Math.max(0, Math.round(value * 10) / 10));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== "" && !Number.isNaN(Number(trimmed))) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return Math.min(10, Math.max(0, Math.round(parsed * 10) / 10));
    }
  }
  return 0;
}

export function formatPriority(value) {
  return normalizePriority(value).toFixed(1);
}

export function priorityTone(value) {
  const n = normalizePriority(value);
  if (n <= 0) return "none";
  if (n <= 3.3) return "low";
  if (n <= 6.6) return "medium";
  if (n <= 8.9) return "high";
  return "urgent";
}

export const PRIORITIES = Array.from({ length: 101 }, (_, idx) => {
  const num = (100 - idx) / 10;
  const value = num.toFixed(1);
  return { value, label: value, num, tone: priorityTone(num), rank: 10 - num };
});

export const GROUP_OPTIONS = [
  { value: "none", label: "None" },
  { value: "state", label: "State" },
  { value: "state_group", label: "State Group" },
  { value: "type", label: "Type" },
  { value: "priority", label: "Priority" },
  { value: "label", label: "Labels" },
];

export const ORDER_OPTIONS = [
  { value: "updated_at", label: "Last updated" },
  { value: "created_at", label: "Created" },
  { value: "priority", label: "Priority" },
  { value: "state", label: "State" },
  { value: "type", label: "Type" },
  { value: "sequence_id", label: "ID" },
  { value: "title", label: "Title" },
];

const HEX_COLOR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
export const validHex = color => typeof color === "string" && HEX_COLOR.test(color.trim()) ? color.trim() : null;

export function planeIcon(name, size = 14) {
  return svg(PLANE_ICON_PATHS[name]).size(size).flex_none();
}

export function stateGroupInfo(group) {
  return STATE_GROUPS.find(g => g.value === group) ?? null;
}

export function stateGroupLabel(group) {
  return stateGroupInfo(group)?.label ?? (group ? group[0].toUpperCase() + group.slice(1) : "No group");
}

export function priorityInfo(priority) {
  const num = normalizePriority(priority);
  const value = num.toFixed(1);
  return { value, label: value, num, tone: priorityTone(num), rank: 10 - num };
}

export function priorityLabel(priority) {
  return priorityInfo(priority).label;
}

export function priorityColor(priority, t) {
  const tone = priorityTone(priority);
  if (tone === "urgent") return t.ansi1 || "#ef4444";
  if (tone === "high") return "#f97316";
  if (tone === "medium") return t.ansi3 || "#eab308";
  if (tone === "low") return t.ansi4 || "#3b82f6";
  return t.dim || "#6b7280";
}

export function stateGroupIcon(group, t, size = 14, color = null) {
  const key = `state-${STATE_GROUPS.some(g => g.value === group) ? group : "unstarted"}`;
  const info = stateGroupInfo(group);
  const ink = validHex(color) ?? info?.color ?? t.dim;
  return div().flex_none().items_center().justify_center().text_color(ink).child(planeIcon(key, size));
}

export function stateDetailFor(name, itemOrCatalog) {
  if (!name) return null;
  if (itemOrCatalog?.state === name && (itemOrCatalog.state_group || itemOrCatalog.state_color)) {
    return { name, group: itemOrCatalog.state_group ?? null, color: itemOrCatalog.state_color ?? null };
  }
  const details = itemOrCatalog?.stateDetails;
  if (Array.isArray(details)) {
    const match = details.find(s => s.name === name);
    if (match) return match;
  }
  return null;
}

export function stateIcon(name, item, catalog, t, size = 14) {
  const detail = stateDetailFor(name, item) ?? stateDetailFor(name, catalog);
  return stateGroupIcon(detail?.group ?? "unstarted", t, size, detail?.color ?? null);
}

export function resolvedType(item, catalog) {
  if (item?.type) return item.type;
  if (item?.type_id && Array.isArray(catalog?.typeDetails)) {
    return catalog.typeDetails.find(type => type.id === item.type_id)?.name ?? null;
  }
  return null;
}

export function typeDetailFor(name, itemOrCatalog) {
  if (!name) return null;
  if (itemOrCatalog?.type === name && itemOrCatalog.type_color) {
    return { name, color: itemOrCatalog.type_color };
  }
  const details = itemOrCatalog?.typeDetails;
  if (Array.isArray(details)) {
    const match = details.find(type => type.name === name);
    if (match) return match;
  }
  return null;
}

export function typeColorFor(name, item, catalog, t) {
  const detail = typeDetailFor(name, item) ?? typeDetailFor(name, catalog);
  return validHex(detail?.color) ?? t.muted;
}

export function typeIcon(name, item, catalog, t, size = 13) {
  return div().flex_none().items_center().justify_center()
    .text_color(name ? typeColorFor(name, item, catalog, t) : t.dim)
    .child(planeIcon("layers", size));
}

export function priorityIcon(priority, t, size = 14) {
  const info = priorityInfo(priority);
  return div().flex_none().items_center().justify_center()
    .text_color(priorityColor(info.num, t))
    .child(planeIcon(`priority-${info.tone}`, size));
}

export function labelColorFor(name, item, catalog, t) {
  const fromItem = item?.label_details?.find(l => l.name === name)?.color;
  const fromCatalog = catalog?.labelDetails?.find(l => l.name === name)?.color;
  return validHex(fromItem) ?? validHex(fromCatalog) ?? t.muted;
}

export function labelDot(color, t, size = 8) {
  return div().size(size).rounded(size / 2).flex_none().bg(validHex(color) ?? t.muted);
}

export function checkboxMark(checked, t) {
  return h_flex().size(15).flex_none().items_center().justify_center().rounded(4).border_1()
    .border_color(checked ? (t.accent || t.solid) : t.border)
    .bg(checked ? (t.accent || t.solid) : "#00000000")
    .text_color(checked ? (t.accent_foreground || t.solid_foreground || "#ffffff") : t.dim)
    .when(checked, el => el.child(icon("check", 10)));
}

export function chip(t, children) {
  return h_flex().h(22).px(6).gap(4).flex_none().items_center().rounded(5)
    .border_1().border_color(t.border).bg(t.raised)
    .text_size(11).text_color(t.foreground).children(children);
}

export function relativeTime(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function sequenceNumber(item) {
  if (Number.isInteger(item.sequence_id)) return item.sequence_id;
  const match = String(item.identifier ?? "").match(/(\d+)$/);
  return match ? Number(match[1]) : 0;
}

export function sortItems(items, orderBy = "updated_at", orderDir = "desc", catalog = null) {
  const dir = orderDir === "asc" ? 1 : -1;
  const stateRank = new Map((catalog?.states ?? []).map((name, idx) => [name, idx]));
  const typeRank = new Map((catalog?.types ?? []).map((name, idx) => [name, idx]));
  const score = item => {
    if (orderBy === "priority") return normalizePriority(item.priority);
    if (orderBy === "state") return stateRank.get(item.state) ?? 9999;
    if (orderBy === "type") return typeRank.get(resolvedType(item, catalog)) ?? 9999;
    if (orderBy === "sequence_id") return sequenceNumber(item);
    if (orderBy === "title") return (item.title ?? "").toLowerCase();
    if (orderBy === "created_at") return Date.parse(item.created_at ?? "") || 0;
    return Date.parse(item.updated_at ?? "") || 0;
  };
  return [...items].sort((a, b) => {
    const va = score(a), vb = score(b);
    const cmp = typeof va === "string" ? va.localeCompare(vb) : va - vb;
    if (cmp !== 0) return cmp * dir;
    return sequenceNumber(b) - sequenceNumber(a);
  });
}

export function groupItems(items, groupBy = "none", catalog = null, showEmpty = false) {
  if (groupBy === "none") return [{ key: "all", label: "All", items, defaults: {} }];

  if (groupBy === "priority") {
    const buckets = new Map();
    if (showEmpty) {
      for (const preset of PRIORITY_PRESETS) buckets.set(preset, []);
    }
    for (const item of items) {
      const key = formatPriority(item.priority);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(item);
    }
    return [...buckets.entries()]
      .sort(([a], [b]) => Number(b) - Number(a))
      .map(([key, bucket]) => ({
        key, label: key, items: bucket,
        prefix: t => priorityIcon(key, t, 14),
        defaults: { priority: key },
      }))
      .filter(g => showEmpty || g.items.length > 0);
  }

  if (groupBy === "state_group") {
    const order = ["backlog", "unstarted", "started", "completed", "cancelled"];
    const buckets = new Map(order.map(g => [g, []]));
    const extra = [];
    for (const item of items) {
      const g = item.state_group ?? stateDetailFor(item.state, catalog)?.group ?? null;
      if (g && buckets.has(g)) buckets.get(g).push(item);
      else extra.push(item);
    }
    const groups = order.map(g => {
      const firstState = catalog?.stateDetails?.find(s => s.group === g)?.name ?? "";
      return {
        key: g, label: stateGroupLabel(g), items: buckets.get(g),
        prefix: t => stateGroupIcon(g, t, 14),
        defaults: firstState ? { state: firstState } : {},
      };
    });
    if (extra.length) {
      groups.push({ key: "__none__", label: "No group", items: extra, prefix: t => stateGroupIcon("unstarted", t, 14), defaults: {} });
    }
    return groups.filter(g => showEmpty || g.items.length > 0);
  }

  if (groupBy === "state") {
    const names = [...(catalog?.states ?? [])];
    for (const item of items) if (item.state && !names.includes(item.state)) names.push(item.state);
    const buckets = new Map(names.map(name => [name, []]));
    const unset = [];
    for (const item of items) {
      if (item.state && buckets.has(item.state)) buckets.get(item.state).push(item);
      else unset.push(item);
    }
    const groups = names.map(name => ({
      key: name, label: name, items: buckets.get(name),
      prefix: t => stateIcon(name, buckets.get(name)[0], catalog, t, 14),
      defaults: { state: name },
    }));
    if (unset.length) {
      groups.push({ key: "__none__", label: "No state", items: unset, prefix: t => stateGroupIcon("unstarted", t, 14), defaults: {} });
    }
    return groups.filter(g => showEmpty || g.items.length > 0);
  }

  if (groupBy === "type") {
    const names = [...(catalog?.types ?? [])];
    for (const item of items) {
      const name = resolvedType(item, catalog);
      if (name && !names.includes(name)) names.push(name);
    }
    const buckets = new Map(names.map(name => [name, []]));
    const unset = [];
    for (const item of items) {
      const name = resolvedType(item, catalog);
      if (name && buckets.has(name)) buckets.get(name).push(item);
      else unset.push(item);
    }
    const groups = names.map(name => ({
      key: name, label: name, items: buckets.get(name),
      prefix: t => typeIcon(name, buckets.get(name)[0], catalog, t, 14),
      defaults: { type: name },
    }));
    if (unset.length) {
      groups.push({
        key: "__none__", label: "No type", items: unset,
        prefix: t => div().text_color(t.dim).child(planeIcon("layers", 13)),
        defaults: {},
      });
    }
    return groups.filter(g => showEmpty || g.items.length > 0);
  }

  if (groupBy === "label") {
    const names = [...(catalog?.labels ?? [])];
    for (const item of items) for (const l of item.labels ?? []) if (!names.includes(l)) names.push(l);
    const buckets = new Map(names.map(name => [name, []]));
    const unlabeled = [];
    for (const item of items) {
      if (!item.labels?.length) { unlabeled.push(item); continue; }
      for (const l of item.labels) buckets.get(l)?.push(item);
    }
    const groups = names.map(name => ({
      key: name, label: name, items: buckets.get(name),
      prefix: t => labelDot(labelColorFor(name, buckets.get(name)[0], catalog, t), t, 9),
      defaults: { labels: [name] },
    }));
    if (unlabeled.length) {
      groups.push({
        key: "__none__", label: "No labels", items: unlabeled,
        prefix: t => div().text_color(t.dim).child(planeIcon("tag", 13)),
        defaults: {},
      });
    }
    return groups.filter(g => showEmpty || g.items.length > 0);
  }

  return [{ key: "all", label: "All", items, defaults: {} }];
}
