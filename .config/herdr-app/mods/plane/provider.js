import { exec, home, readTextFile, window } from "herdr";
import { ClientError, PlaneNetwork } from "../../../../.local/lib/plane/network";
import { createPlaneOperations, itemPath, uuidPattern, validItem, validateWorkItemOptions } from "../../../../.local/lib/plane/work-items";
import { toHtml, toMarkdown } from "../../../../.local/lib/plane/content";

const GROUP_ORDER = { backlog: 0, unstarted: 1, started: 2, completed: 3, cancelled: 4 };
const STATE_GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled"];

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

// Herdr's fetch has a 30-second timeout, follows redirects, and does not expose
// response headers or AbortSignal. Keep the host-specific transport here.
class HerdrPlaneNetwork extends PlaneNetwork {
  constructor(config, sleep) {
    super(config); this.apiKey = config.api_key; this.sleep = sleep;
    this.webBase = `${this.url("projects/").origin}/${encodeURIComponent(config.workspace)}/`;
    this.reads = new Map(); this.items = new Map(); this.opening = new Map();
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

  async function query(command, positionals, options = {}, body) {
    validateWorkItemOptions(command, options);
    const result = await createPlaneOperations(await client(), positionals, options).run(command, body);
    if ("comments" in result) return result.comments.map(comment => ({ ...comment, author: comment.actor }));
    return result.markdown === undefined ? result.metadata : { ...result.metadata, description: result.markdown };
  }

  // Read caches belong to one credential revision. Writes still use the shared
  // operations directly, so revision checks always read the current server item.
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
      const [states, labels] = await Promise.all([
        connection.all(`projects/${project}/states/`), connection.all(`projects/${project}/labels/`),
      ]);
      return { states, labels };
    });
  }

  async function projectFor(connection, identifier) {
    const projects = await readOnce(connection, "projects", () => connection.all("projects/"));
    const project = projects.find(project => project.identifier === identifier);
    if (!project) throw new Error(`Unknown Plane project: ${identifier}`);
    return project;
  }

  function remember(connection, item, identifier) {
    connection.items.set(identifier, { id: item.id, project: item.project });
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

  function summary(connection, item, identifier) {
    const labels = Array.isArray(item.labels) ? item.labels : [];
    return { identifier, title: item.name, sequence_id: item.sequence_id,
      created_at: item.created_at ?? null, updated_at: item.updated_at,
      state: item.state?.name ?? null,
      state_group: item.state?.group ?? null,
      state_color: item.state?.color ?? null,
      labels: labels.map(label => label.name),
      label_details: labels.map(label => ({ name: label.name, color: label.color ?? null })),
      priority: item.priority,
      parent: uuidPattern.test(item.parent?.id) && Number.isInteger(item.parent.sequence_id)
        ? identifier.replace(/\d+$/, String(item.parent.sequence_id)) : null,
      web_url: `${connection.webBase}browse/${encodeURIComponent(identifier)}/`,
      address: { source: connection.url("projects/").href, id: item.id, project: item.project } };
  }

  async function snapshot(connection, identifier) {
    return readOnce(connection, `list:${identifier}`, async () => {
      const project = await projectFor(connection, identifier);
      const rows = await connection.all(`projects/${project.id}/work-items/?fields=id,project,sequence_id,name,created_at,updated_at,state,labels,priority,parent&expand=state,labels,parent`);
      return rows.map(row => {
        const name = `${identifier}-${row.sequence_id}`;
        return summary(connection, remember(connection, validItem(row), name), name);
      });
    });
  }

  const provider = {
    id: "plane", title: "Plane", itemsLabel: "Work items", defaultPriority: "medium",
    automaticRefresh: false,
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
        try { rows = [summary(connection, await readItem(connection, identifier), identifier)]; }
        catch (error) {
          if (!(error instanceof ClientError) || error.status !== 404) throw error;
          return { items: [], matched: 0 };
        }
      } else rows = ready ?? await snapshot(connection, project);
      const matches = rows.filter(item => (exact ? item.identifier.toLowerCase() === exact.toLowerCase()
        : !term || item.title.toLowerCase().includes(term) || item.identifier.toLowerCase().includes(term))
        && matchesClause(item.state_group, filters.state_group)
        && matchesClause(item.state, filters.state)
        && matchesClause(item.priority, filters.priority)
        && matchesClause(item.labels, filters.label));
      return { items: matches.slice(0, limit), matched: matches.length };
    },
    async get(identifier, context) {
      const connection = await client(); knownAddress(connection, identifier, context);
      const item = await readItem(connection, identifier);
      return { ...summary(connection, item, identifier), description: toMarkdown(item.description_html ?? "") };
    },
    async comments(identifier, context) {
      const connection = await client(), item = knownAddress(connection, identifier, context) ?? await readItem(connection, identifier);
      const rows = await connection.all(`${itemPath(item)}comments/?expand=actor`);
      return rows.map(row => ({ id: row.id, created_at: row.created_at,
        author: row.actor?.display_name?.trim() || [row.actor?.first_name, row.actor?.last_name].filter(Boolean).join(" ").trim() || "Unknown author",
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
        body: toMarkdown(saved.comment_html ?? html) };
    },
    fields: async project => {
      const connection = await client(), selected = await projectFor(connection, project);
      const fields = await catalogs(connection, selected.id);
      const states = [...fields.states].sort((a, b) =>
        (GROUP_ORDER[a.group] ?? 9) - (GROUP_ORDER[b.group] ?? 9)
        || (a.sequence ?? 0) - (b.sequence ?? 0)
        || String(a.name).localeCompare(String(b.name)));
      return {
        states: states.map(state => state.name),
        stateDetails: states.map(state => ({
          name: state.name, group: state.group ?? null, color: state.color ?? null,
          sequence: state.sequence ?? 0, default: Boolean(state.default),
        })),
        stateGroups: STATE_GROUPS,
        labels: fields.labels.map(label => label.name),
        labelDetails: fields.labels.map(label => ({ name: label.name, color: label.color ?? null })),
        priorities: ["urgent", "high", "medium", "low", "none"],
      };
    },
    filters: project => provider.fields(project),
    async refresh(project) {
      const connection = await client();
      connection.reads.delete(`list:${project}`);
      const selected = await projectFor(connection, project);
      connection.reads.delete(`fields:${selected.id}`);
    },
    async save(project, base, fields) {
      const options = {};
      for (const name of ["title", "state", "priority", "labels", "parent"]) {
        const previous = base && (name === "state" ? base.state ?? "" : name === "labels" ? base.labels ?? [] : name === "parent" ? base.parent ?? null : base[name]);
        if (base && JSON.stringify(fields[name]) === JSON.stringify(previous)) continue;
        if (!base && (fields[name] === "" || fields[name] === null || name === "labels" && !fields.labels.length)) continue;
        options[name] = name === "parent" ? fields.parent ?? "none" : fields[name];
      }
      const body = !base || fields.description !== base.description ? fields.description : undefined;
      if (base && !Object.keys(options).length && body === undefined) return { item: base };
      if (base) options["expect-updated"] = base.updated_at;
      const receipt = await query(base ? "update" : "create", [base ? base.identifier : project], options, body);
      (await client()).reads.delete(`list:${project}`);
      try { return { item: await provider.get(receipt.identifier) }; }
      catch (error) {
        return { item: { ...base, ...fields, identifier: receipt.identifier, title: receipt.title, updated_at: receipt.updated_at },
          warning: `Saved successfully; could not refresh the saved item: ${error}` };
      }
    },
    async remove(item) {
      await query("delete", [item.identifier], { "expect-updated": item.updated_at });
      const connection = await client();
      connection.reads.delete(`list:${item.identifier.replace(/-\d+$/, "")}`);
      connection.items.delete(item.identifier);
    },
  };
  return provider;
}
