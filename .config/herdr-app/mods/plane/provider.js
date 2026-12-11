import { exec, home, readTextFile, window } from "herdr";
import { ClientError, PlaneNetwork } from "../../../../.local/lib/plane/network";
import { itemPath, priority as parsePriority, uuid, uuidPattern, validItem, validateWorkItemOptions } from "../../../../.local/lib/plane/work-items";
import { equivalentHtml, toHtml, toMarkdown } from "../../../../.local/lib/plane/content";

const GROUP_ORDER = { backlog: 0, unstarted: 1, started: 2, completed: 3, cancelled: 4 };
const STATE_GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled"];
const SNAPSHOT_PAGE_SIZE = 1000;
const REVISION_CONFLICT = "Revision conflict. This item changed on the server; read it again and reconcile the edit.";

const ALL_PRIORITIES = Array.from({ length: 101 }, (_, idx) => ((100 - idx) / 10).toFixed(1));

function formatPriority(value) {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return "0.0";
  return Math.min(10, Math.max(0, Math.round(num * 10) / 10)).toFixed(1);
}

function matchesPriorityClause(actual, clause) {
  if (!clause) return true;
  const op = typeof clause === "object" && !Array.isArray(clause) && clause.op === "is_not" ? "is_not" : "is";
  const rawValues = typeof clause === "string" || typeof clause === "number" ? [clause]
    : Array.isArray(clause) ? clause
      : Array.isArray(clause.values) ? clause.values : [];
  if (!rawValues.length) return true;
  const values = rawValues.map(formatPriority);
  const hit = values.includes(formatPriority(actual));
  return op === "is_not" ? !hit : hit;
}

function matchesClause(actual, clause) {
  if (!clause) return true;
  const op = typeof clause === "object" && !Array.isArray(clause) && clause.op === "is_not" ? "is_not" : "is";
  const values = typeof clause === "string" ? [clause]
    : Array.isArray(clause) ? clause
      : Array.isArray(clause.values) ? clause.values : [];
  if (!values.length) return true;
  const hit = Array.isArray(actual) ? actual.some(v => values.includes(v)) : values.includes(actual);
  return op === "is_not" ? !hit : hit;
}

function oneNamed(rows, name, kind) {
  const matches = rows.filter(row => row.id === name || row.name === name || row.identifier === name);
  if (matches.length !== 1) throw new Error(`${kind} ${JSON.stringify(name)}: expected one match, found ${matches.length}`);
  return matches[0];
}

function workItemTypeId(item) {
  return item.type_id ?? (typeof item.type === "string" ? item.type : null);
}

function catalogLookup(fields) {
  if (!fields) return null;
  return {
    statesById: new Map((fields.states ?? []).map(state => [state.id, state])),
    labelsById: new Map((fields.labels ?? []).map(label => [label.id, label])),
    typesById: new Map((fields.types ?? []).map(type => [type.id, type])),
  };
}

// Herdr's fetch has a 30-second timeout, follows redirects, and does not expose
// response headers or AbortSignal. Keep the host-specific transport here.
class HerdrPlaneNetwork extends PlaneNetwork {
  constructor(config, sleep) {
    super(config); this.apiKey = config.api_key; this.sleep = sleep;
    this.webBase = `${this.url("projects/").origin}/${encodeURIComponent(config.workspace)}/`;
    this.reads = new Map(); this.items = new Map(); this.opening = new Map(); this.seqById = new Map();
  }

  async request(method, path, body) {
    const url = this.url(path), label = `${method} ${path.split("?")[0]}`;
    const uncertain = ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) ? "" : "; outcome unknown";
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(url.href, {
          method, headers: { "x-api-key": this.apiKey, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (response.url !== url.href) throw new ClientError(`${label}: unexpected redirect${uncertain}.`);
        if (response.status === 429 && attempt < 3) {
          try { await this.sleep(1000 * 2 ** attempt); }
          catch { throw new ClientError(`${label}: rate limit wait failed; retry later.`); }
          continue;
        }
        if (!response.ok) throw Object.assign(new ClientError(`${label}: HTTP ${response.status}.`), { status: response.status });
        if (response.status === 204) return undefined;
        try { return await response.json(); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          throw new ClientError(`${label}: HTTP ${response.status} invalid JSON response.`);
        }
      } catch (error) {
        if (error instanceof ClientError) throw error;
        throw new ClientError(`${label}: request failed${uncertain}.`);
      }
    }
  }

  async allPaged(path, perPage = 100) {
    const baseHref = this.url("projects/").href.replace(/projects\/$/, "");
    const url = this.url(path);
    url.searchParams.set("per_page", String(perPage));
    url.searchParams.delete("cursor");
    const results = [];
    const cursors = new Set();
    for (;;) {
      const page = await this.request("GET", url.href.slice(baseHref.length));
      if (Array.isArray(page)) return [...results, ...page];
      if (!page || typeof page !== "object" || !Array.isArray(page.results) || typeof page.next_page_results !== "boolean") {
        throw new ClientError("GET collection: invalid pagination response.");
      }
      results.push(...page.results);
      if (!page.next_page_results) return results;
      if (typeof page.next_cursor !== "string" || !page.next_cursor.trim() || cursors.has(page.next_cursor)) {
        throw new ClientError("GET collection: invalid or repeated pagination cursor.");
      }
      cursors.add(page.next_cursor);
      url.searchParams.set("cursor", page.next_cursor);
    }
  }
}

// Native file reads do not expose permissions. Verify them once per credential
// revision, then reuse the client without spawning a process for each operation.
export function createProvider(sleep) {
  let cached, pending;
  async function client() {
    const path = `${home()}/.config/plane/credentials`;
    let text;
    try { text = await readTextFile(path); }
    catch { throw new Error("Cannot read Plane credentials; configure a private credentials JSON file."); }
    if (text === null) throw new Error("Cannot read Plane credentials; configure a private credentials JSON file.");
    if (cached?.text === text) return cached.client;
    if (pending?.text === text) return pending.promise;
    const promise = (async () => {
      const check = window()?.platform === "windows"
        ? await exec("plane", ["projects"])
        : await exec("sh", ["-c", 'test -f "$1" || exit 1; m=$(stat -Lc %a "$1" 2>/dev/null || stat -Lf %Lp "$1" 2>/dev/null) || exit 1; case "$m" in ""|*[!0-7]*) exit 1;; esac; test "$((0$m & 077))" -eq 0', "plane-credentials", path]);
      if (check.code !== 0) throw new Error(window()?.platform === "windows"
        ? check.stderr?.trim() || "Cannot verify Plane credentials."
        : "Plane credentials must be a private file; use chmod 600.");
      let config;
      try { config = JSON.parse(text); }
      catch { throw new Error("Cannot read Plane credentials; configure a private credentials JSON file."); }
      const connection = new HerdrPlaneNetwork(config, sleep);
      cached = { text, client: connection };
      return connection;
    })();
    pending = { text, promise };
    try { return await promise; }
    finally { if (pending?.promise === promise) pending = undefined; }
  }

  // Read caches belong to one credential revision.
  function readOnce(connection, key, read) {
    if (!connection.reads.has(key)) {
      const entry = {};
      entry.promise = read().then(value => entry.value = value).catch(error => {
        if (connection.reads.get(key) === entry) connection.reads.delete(key);
        throw error;
      });
      connection.reads.set(key, entry);
    }
    return connection.reads.get(key).promise;
  }

  function catalogs(connection, project) {
    return readOnce(connection, `fields:${project}`, async () => {
      const [states, labels, types] = await Promise.all([
        connection.all(`projects/${project}/states/`),
        connection.all(`projects/${project}/labels/`),
        connection.all(`projects/${project}/work-item-types/`).catch(error =>
          error instanceof ClientError && error.status === 404 ? [] : Promise.reject(error)),
      ]);
      return { states, labels, types };
    });
  }

  async function resolveCatalogRows(connection, projectId, kind, names) {
    let fields = await catalogs(connection, projectId);
    const rows = () => kind === "states" ? fields.states : kind === "types" ? fields.types : fields.labels;
    const missing = names.some(name => !rows().some(row => row.id === name || row.name === name));
    if (missing) {
      connection.reads.delete(`fields:${projectId}`);
      fields = await catalogs(connection, projectId);
    }
    return { fields, rows: rows() };
  }

  async function projectFor(connection, identifier) {
    const projects = await readOnce(connection, "projects", () => connection.all("projects/"));
    const project = projects.find(project => project.identifier === identifier);
    if (!project) throw new Error(`Unknown Plane project: ${identifier}`);
    return project;
  }

  function remember(connection, item, identifier) {
    connection.items.set(identifier, { id: item.id, project: item.project });
    if (Number.isInteger(item.sequence_id)) connection.seqById.set(item.id, item.sequence_id);
    return item;
  }

  function knownAddress(connection, identifier, context) {
    const address = context?.address;
    if (context?.identifier === identifier && address?.source === connection.url("projects/").href
      && uuidPattern.test(address.id) && uuidPattern.test(address.project)) {
      if (!connection.items.has(identifier)) remember(connection, address, identifier);
    }
    return connection.items.get(identifier);
  }

  async function readItem(connection, identifier) {
    if (connection.opening.has(identifier)) return connection.opening.get(identifier);
    const pending = connection.request("GET", `work-items/${encodeURIComponent(identifier)}/?expand=state,labels,parent`)
      .then(item => remember(connection, validItem(item), identifier))
      .finally(() => connection.opening.delete(identifier));
    connection.opening.set(identifier, pending);
    return pending;
  }

  function resolveParentIdentifier(connection, item, identifier, idToSeq = null) {
    if (!item.parent) return null;
    if (typeof item.parent === "object" && uuidPattern.test(item.parent.id) && Number.isInteger(item.parent.sequence_id)) {
      connection.seqById.set(item.parent.id, item.parent.sequence_id);
      return identifier.replace(/\d+$/, String(item.parent.sequence_id));
    }
    if (typeof item.parent === "string" && uuidPattern.test(item.parent)) {
      const sequence = idToSeq?.get(item.parent) ?? connection.seqById.get(item.parent);
      if (Number.isInteger(sequence)) return identifier.replace(/\d+$/, String(sequence));
    }
    return null;
  }

  async function detailLookup(connection, item) {
    const fields = connection.reads.get(`fields:${item.project}`)?.value;
    const typeId = workItemTypeId(item);
    if (typeId && !(item.type && typeof item.type === "object") && !fields?.types.some(type => type.id === typeId)) {
      return catalogLookup((await resolveCatalogRows(connection, item.project, "types", [typeId])).fields);
    }
    return catalogLookup(fields);
  }

  function summaryComplete(connection, item, lookup = null, idToSeq = null) {
    if (!Number.isInteger(item.sequence_id)) return false;
    if (item.state && typeof item.state === "string" && !lookup?.statesById?.has(item.state)) return false;
    const typeId = workItemTypeId(item);
    if (typeId && !lookup?.typesById.has(typeId) && !(item.type && typeof item.type === "object")) return false;
    const labels = Array.isArray(item.labels) ? item.labels : [];
    for (const label of labels) {
      if (typeof label === "string" && !lookup?.labelsById?.has(label)) return false;
    }
    if (item.parent && typeof item.parent === "string") {
      if (!uuidPattern.test(item.parent)) return false;
      const sequence = idToSeq?.get(item.parent) ?? connection.seqById.get(item.parent);
      if (!Number.isInteger(sequence)) return false;
    }
    return true;
  }

  function summary(connection, item, identifier, lookup = null, idToSeq = null) {
    const stateObj = item.state && typeof item.state === "object"
      ? item.state
      : typeof item.state === "string" ? lookup?.statesById?.get(item.state) ?? null : null;
    const rawTypeId = workItemTypeId(item);
    const typeObj = item.type && typeof item.type === "object"
      ? item.type
      : rawTypeId ? lookup?.typesById?.get(rawTypeId) ?? null : null;
    const rawLabels = Array.isArray(item.labels) ? item.labels : [];
    const resolvedLabels = rawLabels
      .map(label => label && typeof label === "object" ? label : typeof label === "string" ? lookup?.labelsById?.get(label) ?? null : null)
      .filter(Boolean);
    return { identifier, title: item.name, sequence_id: item.sequence_id,
      created_at: item.created_at ?? null, updated_at: item.updated_at,
      creation_attribution: item.creation_attribution, body_edit_attribution: item.body_edit_attribution,
      state: stateObj?.name ?? null,
      state_group: stateObj?.group ?? null,
      state_color: stateObj?.color ?? null,
      type: typeObj?.name ?? null,
      type_id: typeObj?.id ?? rawTypeId ?? null,
      type_color: typeObj?.logo_props?.color ?? typeObj?.color ?? null,
      labels: resolvedLabels.map(label => label.name),
      label_details: resolvedLabels.map(label => ({ name: label.name, color: label.color ?? null })),
      priority: formatPriority(item.priority),
      parent: resolveParentIdentifier(connection, item, identifier, idToSeq),
      web_url: `${connection.webBase}browse/${encodeURIComponent(identifier)}/`,
      address: { source: connection.url("projects/").href, id: item.id, project: item.project } };
  }

  function patchSnapshot(connection, project, item, created) {
    const key = `list:${project}`;
    const entry = connection.reads.get(key);
    if (!entry) return;
    if (!Array.isArray(entry.value)) {
      connection.reads.delete(key);
      return;
    }
    const { description: _description, ...row } = item;
    const index = entry.value.findIndex(existing => existing.identifier === row.identifier);
    if (index >= 0) entry.value[index] = row;
    else if (created) entry.value.unshift(row);
    entry.promise = Promise.resolve(entry.value);
  }

  function removeFromSnapshot(connection, project, identifier) {
    const key = `list:${project}`;
    const entry = connection.reads.get(key);
    if (!entry) return;
    if (!Array.isArray(entry.value)) {
      connection.reads.delete(key);
      return;
    }
    entry.value = entry.value.filter(existing => existing.identifier !== identifier);
    entry.promise = Promise.resolve(entry.value);
  }

  async function snapshot(connection, identifier) {
    return readOnce(connection, `list:${identifier}`, async () => {
      const project = await projectFor(connection, identifier);
      const [rows, fields] = await Promise.all([
        connection.allPaged(`projects/${project.id}/work-items/?fields=id,project,sequence_id,name,created_at,updated_at,state,labels,priority,parent,type_id`, SNAPSHOT_PAGE_SIZE),
        catalogs(connection, project.id),
      ]);
      const lookup = catalogLookup(fields);
      const idToSeq = new Map(rows.map(row => [row.id, row.sequence_id]));
      return rows.map(row => {
        const name = `${identifier}-${row.sequence_id}`;
        return summary(connection, remember(connection, validItem(row), name), name, lookup, idToSeq);
      });
    });
  }

  async function resolveParentId(connection, value, projectId, selfId) {
    if (value === "none") return null;
    if (uuidPattern.test(value) || !/^.+-\d+$/.test(value)) {
      throw new Error("Expected an item identifier such as MEKUGI-123, not the UUID in an id field");
    }
    const known = connection.items.get(value);
    if (known) {
      if (known.project !== projectId) throw new Error("Parent must belong to the same project");
      if (known.id === selfId) throw new Error("An item cannot be its own parent");
      return known.id;
    }
    const parent = validItem(await connection.request("GET", `work-items/${encodeURIComponent(value)}/`));
    remember(connection, parent, value);
    if (parent.project !== projectId) throw new Error("Parent must belong to the same project");
    if (parent.id === selfId) throw new Error("An item cannot be its own parent");
    return parent.id;
  }

  async function buildFieldBody(connection, projectId, options, selfId) {
    const patch = {};
    if (options.title !== undefined) patch.name = options.title;
    if (options.priority !== undefined) patch.priority = parsePriority(String(options.priority));
    const tasks = [];
    let resolvedFields = connection.reads.get(`fields:${projectId}`)?.value ?? null;
    if (options.state !== undefined) {
      tasks.push(resolveCatalogRows(connection, projectId, "states", [options.state]).then(({ fields, rows }) => {
        resolvedFields = fields;
        patch.state = oneNamed(rows, options.state, "State").id;
      }));
    }
    if (options.type !== undefined) {
      if (options.type === "none" || options.type === "" || options.type === null) {
        patch.type_id = null;
      } else {
        tasks.push(resolveCatalogRows(connection, projectId, "types", [options.type]).then(({ fields, rows }) => {
          resolvedFields = fields;
          patch.type_id = oneNamed(rows, options.type, "Type").id;
        }));
      }
    }
    if (options.labels !== undefined) {
      const labelNames = Array.isArray(options.labels) ? options.labels : [];
      tasks.push(resolveCatalogRows(connection, projectId, "labels", labelNames).then(({ fields, rows }) => {
        resolvedFields = fields;
        patch.labels = [...new Set(labelNames.map(name => oneNamed(rows, name, "Label").id))];
      }));
    }
    if (options.parent !== undefined) {
      tasks.push(resolveParentId(connection, options.parent, projectId, selfId).then(id => { patch.parent = id; }));
    }
    if (tasks.length) await Promise.all(tasks);
    return { patch, fields: resolvedFields ?? connection.reads.get(`fields:${projectId}`)?.value ?? null };
  }

  const provider = {
    id: "plane", title: "Plane", itemsLabel: "Work items", defaultPriority: "5.0",
    automaticRefresh: false, supportsTypes: true,
    async projects() {
      const connection = await client();
      connection.reads.delete("projects");
      return (await readOnce(connection, "projects", () => connection.all("projects/")))
        .map(({ name, identifier }) => ({ name, identifier }));
    },
    async list(project, limit, search = "", _previous, filters = {}) {
      const connection = await client(), term = search.trim().toLowerCase();
      const exact = /^\d+$/.test(term) ? `${project}-${term}` : /^.+-\d+$/.test(term) ? term : null;
      if (exact && exact.replace(/-\d+$/, "").toLowerCase() !== project.toLowerCase()) return { items: [], matched: 0 };
      const ready = connection.reads.get(`list:${project}`)?.value;
      let rows;
      if (exact && !ready) {
        const identifier = `${project}-${exact.match(/\d+$/)[0]}`;
        try {
          const item = await readItem(connection, identifier);
          const lookup = await detailLookup(connection, item);
          rows = [summary(connection, item, identifier, lookup)];
        }
        catch (error) {
          if (!(error instanceof ClientError) || error.status !== 404) throw error;
          return { items: [], matched: 0 };
        }
      } else rows = ready ?? await snapshot(connection, project);
      const matches = rows.filter(item => (exact ? item.identifier.toLowerCase() === exact.toLowerCase()
        : !term || item.title.toLowerCase().includes(term) || item.identifier.toLowerCase().includes(term))
        && matchesClause(item.state_group, filters.state_group)
        && matchesClause(item.state, filters.state)
        && matchesClause(item.type, filters.type)
        && matchesPriorityClause(item.priority, filters.priority)
        && matchesClause(item.labels, filters.label));
      return { items: matches.slice(0, limit), matched: matches.length };
    },
    async get(identifier, context) {
      const connection = await client(); knownAddress(connection, identifier, context);
      const item = await readItem(connection, identifier);
      const lookup = await detailLookup(connection, item);
      return { ...summary(connection, item, identifier, lookup), description: toMarkdown(item.description_html ?? "") };
    },
    async modifyType(project, type, changes) {
      const connection = await client(), selected = await projectFor(connection, project);
      const path = `projects/${selected.id}/work-item-types/${type ? uuid(type.id) + "/" : ""}`;
      if (changes === null) {
        if (!type || type.default) throw new Error("Set another default before removing this type.");
        await connection.request("DELETE", path);
      } else {
        const patch = {};
        if (!changes.name.trim()) throw new Error("Type name is required.");
        if (!type || changes.name.trim() !== type.name) patch.name = changes.name.trim();
        if (changes.description !== (type?.description ?? "")) patch.description = changes.description;
        if (changes.color !== (type?.color ?? "")) {
          if (changes.color && !/^#[0-9a-f]{6}$/i.test(changes.color)) throw new Error("Enter a hex color such as #3366ff.");
          const props = { ...type?.logo_props };
          if (changes.color) props.color = changes.color;
          else delete props.color;
          patch.logo_props = props;
        }
        if (changes.default && !type?.default) patch.is_default = true;
        if (Object.keys(patch).length) await connection.request(type ? "PATCH" : "POST", path, patch);
      }
      connection.reads.delete(`fields:${selected.id}`);
      connection.reads.delete(`list:${project}`);
    },
    async archivedItems(project) {
      const connection = await client(), selected = await projectFor(connection, project);
      const rows = await connection.allPaged(`projects/${selected.id}/archived-work-items/?fields=id,sequence_id,name,archived_at`);
      return rows.map(row => ({ id: row.id, project: selected.id, title: row.name,
        identifier: `${project}-${row.sequence_id}`, archived_at: row.archived_at }));
    },
    async setArchived(project, item, archived) {
      const connection = await client(), selected = await projectFor(connection, project);
      const target = archived ? knownAddress(connection, item.identifier, item) ?? await readItem(connection, item.identifier) : item;
      if (target.project !== selected.id) throw new Error("Work item belongs to another project.");
      await connection.request(archived ? "POST" : "DELETE", `projects/${selected.id}/work-items/${uuid(target.id)}/archive/`);
      connection.reads.delete(`list:${project}`);
    },
    async bodyHistory(identifier, context) {
      const connection = await client(), item = knownAddress(connection, identifier, context) ?? await readItem(connection, identifier);
      const rows = await connection.allPaged(`${itemPath(item)}activities/?fields=id,field,diff,actor,signature,created_at&expand=actor&order_by=-created_at`);
      return rows.filter(row => row.field === "description" && row.diff).map(row => ({
        id: row.id, diff: row.diff, attribution: {
          actor_id: row.actor?.id ?? (typeof row.actor === "string" ? row.actor : null),
          display_name: row.actor?.display_name, signature: row.signature, at: row.created_at,
        },
      }));
    },
    async comments(identifier, context) {
      const connection = await client(), item = knownAddress(connection, identifier, context) ?? await readItem(connection, identifier);
      const rows = await connection.all(`${itemPath(item)}comments/?expand=actor`);
      return rows.map(row => ({ id: row.id, created_at: row.created_at,
        author: row.actor?.display_name?.trim() || [row.actor?.first_name, row.actor?.last_name].filter(Boolean).join(" ").trim() || "Unknown author",
        creation_attribution: row.creation_attribution, edit_attribution: row.edit_attribution,
        body: toMarkdown(row.comment_html) }));
    },
    async comment(item, markdown) {
      const text = markdown.trim();
      if (!text) throw new Error("Comment cannot be empty.");
      const connection = await client();
      const target = knownAddress(connection, item.identifier, item) ?? await readItem(connection, item.identifier);
      const html = toHtml(text);
      const saved = await connection.request("POST", `${itemPath(target)}comments/`, { comment_html: html });
      return { id: saved.id, created_at: saved.created_at,
        author: saved.actor?.display_name?.trim() || [saved.actor?.first_name, saved.actor?.last_name].filter(Boolean).join(" ").trim() || "You",
        creation_attribution: saved.creation_attribution, edit_attribution: saved.edit_attribution,
        body: toMarkdown(saved.comment_html ?? html) };
    },
    fields: async project => {
      const connection = await client(), selected = await projectFor(connection, project);
      const fields = await catalogs(connection, selected.id);
      const states = [...fields.states].sort((a, b) =>
        (GROUP_ORDER[a.group] ?? 9) - (GROUP_ORDER[b.group] ?? 9)
        || (a.sequence ?? 0) - (b.sequence ?? 0)
        || String(a.name).localeCompare(String(b.name)));
      const types = [...(fields.types ?? [])].sort((a, b) =>
        (a.level ?? 0) - (b.level ?? 0) || String(a.name).localeCompare(String(b.name)));
      return {
        states: states.map(state => state.name),
        stateDetails: states.map(state => ({
          name: state.name, group: state.group ?? null, color: state.color ?? null,
          sequence: state.sequence ?? 0, default: Boolean(state.default),
        })),
        stateGroups: STATE_GROUPS,
        types: types.map(type => type.name),
        typeDetails: types.map(type => ({
          id: type.id, name: type.name, description: type.description ?? "", logo_props: type.logo_props,
          color: type.logo_props?.color ?? type.color ?? null,
          default: Boolean(type.is_default), level: type.level ?? 0,
        })),
        labels: fields.labels.map(label => label.name),
        labelDetails: fields.labels.map(label => ({ name: label.name, color: label.color ?? null })),
        priorities: ALL_PRIORITIES,
      };
    },
    filters: project => provider.fields(project),
    async refresh(project) {
      const connection = await client();
      connection.reads.delete(`list:${project}`);
      const projects = connection.reads.get("projects")?.value;
      const selected = Array.isArray(projects) ? projects.find(entry => entry.identifier === project) : null;
      if (selected) connection.reads.delete(`fields:${selected.id}`);
    },
    async save(project, base, fields) {
      const options = {};
      for (const name of ["title", "state", "type", "priority", "labels", "parent"]) {
        if (fields[name] === undefined) continue;
        const previous = base && (name === "state" ? base.state ?? "" : name === "type" ? base.type ?? base.type_id ?? "" : name === "labels" ? base.labels ?? [] : name === "parent" ? base.parent ?? null : base[name]);
        const nextVal = name === "priority" ? formatPriority(fields[name]) : fields[name];
        const prevVal = base && name === "priority" ? formatPriority(previous) : previous;
        if (base && JSON.stringify(nextVal) === JSON.stringify(prevVal)) continue;
        if (!base && (fields[name] === "" || fields[name] === null || name === "labels" && !fields.labels.length)) continue;
        options[name] = name === "parent" ? fields.parent ?? "none"
          : name === "type" ? (fields.type || "none") : nextVal;
      }
      const body = !base || fields.description !== base.description ? fields.description : undefined;
      if (base && !Object.keys(options).length && body === undefined) return { item: base };
      validateWorkItemOptions(base ? "update" : "create", options);
      const connection = await client();

      let saved, identifier, catalogFields, canonicalDescription;
      if (!base) {
        const selected = await projectFor(connection, project);
        const built = await buildFieldBody(connection, selected.id, options, undefined);
        catalogFields = built.fields;
        const payload = { ...built.patch };
        if (body !== undefined) payload.description_html = toHtml(body);
        saved = validItem(await connection.request("POST", `projects/${selected.id}/work-items/`, payload));
        if (typeof payload.description_html === "string" && !equivalentHtml(payload.description_html, saved.description_html ?? "")) {
          throw new Error(`Created ${selected.identifier}-${saved.sequence_id}, but body verification failed. Inspect before retrying.`);
        }
        identifier = `${selected.identifier}-${saved.sequence_id}`;
        canonicalDescription = typeof saved.description_html === "string" ? toMarkdown(saved.description_html) : (body ?? "");
      } else {
        identifier = base.identifier;
        const known = knownAddress(connection, identifier, base);
        let target = known;
        let currentUpdatedAt, currentDescriptionHtml;
        let built;
        if (known && body === undefined) {
          const [rev, resolved] = await Promise.all([
            connection.request("GET", `${itemPath(known)}?fields=updated_at`),
            buildFieldBody(connection, known.project, options, known.id),
          ]);
          currentUpdatedAt = rev?.updated_at;
          built = resolved;
        } else {
          const [currentItem, resolved] = known
            ? await Promise.all([
                connection.request("GET", `work-items/${encodeURIComponent(identifier)}/`).then(validItem),
                buildFieldBody(connection, known.project, options, known.id),
              ])
            : [validItem(await connection.request("GET", `work-items/${encodeURIComponent(identifier)}/`)), null];
          remember(connection, currentItem, identifier);
          target = { id: currentItem.id, project: currentItem.project };
          currentUpdatedAt = currentItem.updated_at;
          currentDescriptionHtml = currentItem.description_html ?? "";
          if (resolved) {
            built = resolved;
          } else {
            built = await buildFieldBody(connection, target.project, options, target.id);
            if (Object.keys(options).length) {
              const rev = await connection.request("GET", `${itemPath(target)}?fields=updated_at`);
              currentUpdatedAt = rev?.updated_at;
            }
          }
        }
        if (base.updated_at !== undefined && currentUpdatedAt !== base.updated_at) throw new Error(REVISION_CONFLICT);
        catalogFields = built.fields;
        const payload = { ...built.patch };
        let html;
        if (body !== undefined) {
          html = toHtml(body);
          if (html !== (currentDescriptionHtml ?? "")) payload.description_html = html;
        }
        if (!Object.keys(payload).length) return { item: base };
        saved = validItem(await connection.request("PATCH", itemPath(target), payload));
        if (html !== undefined && payload.description_html !== undefined) {
          const canonical = typeof saved.description_html === "string" ? saved.description_html
            : (await connection.request("GET", itemPath(target))).description_html ?? "";
          if (!equivalentHtml(html, canonical)) {
            throw new Error(`Item ${identifier} was written but description verification failed. Inspect it before retrying.`);
          }
          canonicalDescription = toMarkdown(canonical);
        } else {
          canonicalDescription = typeof saved.description_html === "string"
            ? toMarkdown(saved.description_html)
            : (base.description ?? "");
        }
      }

      remember(connection, saved, identifier);
      const lookup = catalogLookup(catalogFields ?? connection.reads.get(`fields:${saved.project}`)?.value ?? null);
      if (summaryComplete(connection, saved, lookup)) {
        const item = { ...summary(connection, saved, identifier, lookup), description: canonicalDescription };
        patchSnapshot(connection, project, item, !base);
        return { item };
      }
      try {
        const item = await provider.get(identifier);
        patchSnapshot(connection, project, item, !base);
        return { item };
      } catch (error) {
        connection.reads.delete(`list:${project}`);
        return {
          item: { ...base, ...fields, identifier, title: saved.name, updated_at: saved.updated_at },
          warning: `Saved successfully; could not refresh the saved item: ${error}`,
        };
      }
    },
    async remove(item) {
      const connection = await client();
      const known = knownAddress(connection, item.identifier, item);
      let target = known;
      let currentUpdatedAt;
      if (known) {
        const rev = await connection.request("GET", `${itemPath(known)}?fields=updated_at`);
        currentUpdatedAt = rev?.updated_at;
      } else {
        const current = validItem(await connection.request("GET", `work-items/${encodeURIComponent(item.identifier)}/`));
        target = { id: current.id, project: current.project };
        currentUpdatedAt = current.updated_at;
      }
      if (item.updated_at !== undefined && currentUpdatedAt !== item.updated_at) throw new Error(REVISION_CONFLICT);
      await connection.request("DELETE", itemPath(target));
      removeFromSnapshot(connection, item.identifier.replace(/-\d+$/, ""), item.identifier);
      connection.items.delete(item.identifier);
    },
  };
  return provider;
}
