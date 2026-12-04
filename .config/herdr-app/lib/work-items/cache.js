// Storage is private to each native mod, including when the implementation is shared.
// Each project's unfiltered list stays cached. Details, comments and queried lists keep
// their most recently used entries, so the stored value and each write stay small.
const limits = { details: 50, comments: 50, queries: 20 };
// Unfiltered lists are keyed by their project; queried lists by a JSON key.
const queried = (key, list) => (list.project ?? key) !== key;

export function hasActiveFilters(filters = {}) {
  return Object.values(filters ?? {}).some(value => {
    if (!value) return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === "object") return Array.isArray(value.values) && value.values.length > 0;
    return Boolean(value);
  });
}

export class WorkItemsCache {
  constructor(provider) {
    this.provider = provider;
    const stored = JSON.parse(localStorage.getItem("cache") ?? "{}");
    this.data = { projects: stored.projects ?? [], lists: stored.lists ?? {}, details: stored.details ?? {},
      comments: stored.comments ?? {}, recent: stored.recent ?? {} };
    if (this.prune()) localStorage.setItem("cache", JSON.stringify(this.data));
  }

  save() { this.prune(); localStorage.setItem("cache", JSON.stringify(this.data)); }

  // Recency is recorded explicitly: numeric identifiers do not keep object insertion order.
  touch(kind, key) {
    const recent = this.data.recent[kind] ?? [], index = recent.indexOf(key);
    if (index >= 0) recent.splice(index, 1);
    recent.push(key); this.data.recent[kind] = recent;
  }

  // Drops the least recently used entries beyond each limit and returns whether anything
  // changed. Entries without a recorded use, such as data stored before the limits, are oldest.
  prune() {
    let changed = false;
    for (const [kind, limit] of Object.entries(limits)) {
      const store = kind === "queries" ? this.data.lists : this.data[kind];
      const previous = this.data.recent[kind] ?? [];
      const present = new Set(Object.keys(store).filter(key => kind !== "queries" || queried(key, store[key])));
      const recent = previous.filter(key => present.delete(key));
      const order = [...present, ...recent], excess = Math.max(0, order.length - limit);
      for (const key of order.slice(0, excess)) delete store[key];
      if (excess || order.length !== previous.length) changed = true;
      this.data.recent[kind] = order.slice(excess);
    }
    return changed;
  }

  key(project, search = "", filters = {}) {
    const entries = Object.entries(filters ?? {})
      .map(([name, value]) => {
        if (!value) return null;
        if (typeof value === "string") return [name, value];
        if (Array.isArray(value)) {
          const sorted = [...new Set(value.filter(Boolean))].sort();
          return sorted.length ? [name, sorted] : null;
        }
        if (typeof value === "object" && Array.isArray(value.values)) {
          const sorted = [...new Set(value.values.filter(Boolean))].sort();
          return sorted.length ? [name, value.op === "is_not" ? { op: "is_not", values: sorted } : sorted] : null;
        }
        return null;
      })
      .filter(Boolean)
      .sort(([a], [b]) => a.localeCompare(b));
    if (entries.length) return JSON.stringify([project, search, entries]);
    return search ? JSON.stringify([project, search]) : project;
  }

  async projects() {
    const projects = await this.provider.projects();
    this.data.projects = projects; this.save();
    return projects;
  }

  async list(project, limit, search = "", filters = {}) {
    const key = this.key(project, search, filters), previous = this.data.lists[key];
    const result = await this.provider.list(project, limit, search, previous && limit > previous.limit ? previous : undefined, filters);
    this.data.lists[key] = { ...result, project, search, filters, limit };
    if (key !== project) this.touch("queries", key);
    this.save(); return result;
  }

  async get(identifier, context) {
    const item = await this.provider.get(identifier, context);
    this.data.details[identifier] = item; this.touch("details", identifier); this.save();
    return item;
  }

  async comments(identifier, context) {
    const comments = await this.provider.comments(identifier, context);
    this.data.comments[identifier] = comments; this.touch("comments", identifier); this.save();
    return comments;
  }

  remember(project, item, created) {
    this.data.details[item.identifier] = item; this.touch("details", item.identifier);
    this.reconcile(project, item.identifier, item, created);
  }

  remove(project, identifier) {
    delete this.data.details[identifier]; delete this.data.comments[identifier];
    this.reconcile(project, identifier);
  }

  reconcile(project, identifier, item, created = false) {
    for (const [key, list] of Object.entries(this.data.lists)) {
      if ((list.project ?? key) !== project) continue;
      // Only the provider knows its query semantics. Revalidate queried lists
      // after a mutation rather than guessing whether an edited item still matches.
      if (list.search || hasActiveFilters(list.filters)) { delete this.data.lists[key]; continue; }
      const index = list.items.findIndex(row => row.identifier === identifier);
      if (item) {
        const { description, ...summary } = item;
        if (index >= 0) list.items[index] = summary;
        else if (created) { list.items.unshift(summary); list.matched++; }
      } else {
        if (index >= 0) list.items.splice(index, 1);
        list.matched = Math.max(0, list.matched - 1);
      }
      list.shown = list.items.length;
      list.limit = Math.max(list.limit, list.shown);
    }
    this.save();
  }
}
