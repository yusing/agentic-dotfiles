import { ClientError, type PlaneNetwork } from "./network";
import { editorWarnings, equivalentHtml, toHtml, toMarkdown } from "./content";

type Named = { id: string; name: string; description?: string; logo_props?: Record<string, unknown>; identifier?: string; is_default?: boolean };
export type Attribution = {
  actor_id: string | null; display_name: string | null; at: string;
  signature: Record<string, string> | null;
};
export type Item = {
  creation_attribution?: Attribution | null; body_edit_attribution?: Attribution | null;
  id: string; project: string; sequence_id: number; name: string;
  updated_at: string; description_html?: string | null; state: string | null;
  type?: string | null; type_id?: string | null;
  labels: string[]; priority: number; parent: string | null;
};
export type Comment = { id: string; comment_html: string; created_at: string; actor?: string;
  creation_attribution?: Attribution | null; edit_attribution?: Attribution | null };
type Activity = { id: string; field: string | null; verb: string; diff: string | null;
  created_at: string; epoch: number | null; actor: { id: string; display_name: string } | null;
  signature: Attribution["signature"] };
export type WorkItemOptions = Record<string, string | string[] | boolean | undefined>;
type Result = { metadata: Record<string, unknown>; markdown?: string }
  | { comments: (Omit<Comment, "comment_html"> & { body: string })[] };

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuid(value: string): string {
  if (!uuidPattern.test(value)) throw new Error("Expected an item or asset UUID");
  return value;
}
function oneNamed(rows: Named[], name: string, kind: string): Named {
  const matches = rows.filter(row => row.id === name || row.name === name || row.identifier === name);
  if (matches.length !== 1) throw new Error(`${kind} ${JSON.stringify(name)}: expected one match, found ${matches.length}`);
  return matches[0];
}
export function priority(value: string): number {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d)?$/.test(trimmed)) throw new Error("Priority must be a number from 0 to 10 in 0.1 steps");
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10) {
    throw new Error("Priority must be a number from 0 to 10 in 0.1 steps");
  }
  return Math.round(parsed * 10) / 10;
}
export function itemTypeId(item: Pick<Item, "type" | "type_id">): string | null {
  return item.type_id ?? item.type ?? null;
}
export function itemPath(item: Pick<Item, "project" | "id">): string {
  return `projects/${uuid(item.project)}/work-items/${uuid(item.id)}/`;
}
export function validItem(item: Item): Item {
  if (!item || typeof item.name !== "string" || typeof item.updated_at !== "string" || !Array.isArray(item.labels)) {
    throw new Error("Plane returned an incomplete work item");
  }
  uuid(item.id); uuid(item.project);
  return item;
}

export function validateWorkItemOptions(command: string, values: WorkItemOptions): void {
  const option = (name: string) => typeof values[name] === "string" ? values[name] as string : undefined;
  if (option("priority") !== undefined) priority(option("priority")!);
  if (command === "create" && !option("title")) throw new Error("create requires --title");
  if (option("title") !== undefined && !option("title")!.trim()) throw new Error("Title must not be empty");
  if (values.labels !== undefined && ["label", "add-label", "remove-label"].some(name => option(name) !== undefined)) {
    throw new Error("Use --labels or --label/--add-label/--remove-label, not both");
  }
}

export function createPlaneOperations(client: PlaneNetwork, positionals: string[], values: WorkItemOptions,
  bodyActivity?: (item: Item, before: string, after: string) => Promise<void>) {
  const option = (name: string) => typeof values[name] === "string" ? values[name] as string : undefined;
  let projectCache: Promise<Named[]> | undefined;
  const projects = () => projectCache ??= client.all<Named>("projects/");
  const project = async (name: string) => oneNamed(await projects(), name, "Project");
  const getItem = async (identifier: string) => {
    if (uuidPattern.test(identifier) || !/^.+-\d+$/.test(identifier)) {
      throw new Error("Expected an item identifier such as MEKUGI-123, not the UUID in an id field");
    }
    return validItem(await client.request<Item>("GET", `work-items/${encodeURIComponent(identifier)}/`));
  };
  const catalog = (pid: string, kind: string) => client.all<Named>(`projects/${uuid(pid)}/${kind}/`);
  const receipt = (item: Item, identifier: string, changed?: string[]) => ({
    identifier, title: item.name, creation_attribution: item.creation_attribution,
    body_edit_attribution: item.body_edit_attribution,
    updated_at: item.updated_at, ...(changed ? { changed } : {}),
  });
  const parentIdentifier = async (item: Item, identifier: string, known = new Map<string, string | null>()) => {
    if (!item.parent) return null;
    if (!known.has(item.parent)) {
      try {
        const parent = validItem(await client.request<Item>("GET", itemPath({ project: item.project, id: item.parent })));
        known.set(item.parent, identifier.replace(/\d+$/, String(parent.sequence_id)));
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) {
          known.set(item.parent, null);
        } else {
          throw error;
        }
      }
    }
    return known.get(item.parent) ?? null;
  };
  const parentId = async (value: string, pid: string, self?: string) => {
    if (value === "none") return null;
    const parent = await getItem(value);
    if (parent.project !== pid) throw new Error("Parent must belong to the same project");
    if (parent.id === self) throw new Error("An item cannot be its own parent");
    return parent.id;
  };
  const fields = async (pid: string, item?: Item) => {
    const body: Record<string, unknown> = {};
    if (option("title") !== undefined) body.name = option("title");
    if (option("priority") !== undefined) body.priority = priority(option("priority")!);
    if (option("state") !== undefined) body.state = oneNamed(await catalog(pid, "states"), option("state")!, "State").id;
    if (option("type") !== undefined) {
      body.type_id = option("type") === "none" ? null : oneNamed(await catalog(pid, "work-item-types"), option("type")!, "Type").id;
    }
    if (option("parent") !== undefined) body.parent = await parentId(option("parent")!, pid, item?.id);
    if (["labels", "label", "add-label", "remove-label"].some(name => values[name] !== undefined)) {
      const labels = await catalog(pid, "labels");
      const ids = (value: string) => value === "" ? [] : value.split(",").map(name => oneNamed(labels, name.trim(), "Label").id);
      const base = Array.isArray(values.labels) ? values.labels.map(name => oneNamed(labels, name, "Label").id)
        : option("labels") !== undefined ? ids(option("labels")!) : item?.labels ?? [];
      const removed = new Set(ids(option("remove-label") ?? ""));
      const single = option("label") === undefined ? [] : [oneNamed(labels, option("label")!, "Label").id];
      body.labels = [...new Set([...base, ...single, ...ids(option("add-label") ?? "")])].filter(id => !removed.has(id));
    }
    return body;
  };
  const bodyVerification = (html: string) => {
    const warnings = editorWarnings(html);
    return { verified: true, verification_scope: "server-readback", ...(warnings.length ? { warnings } : {}) };
  };
  const saveBody = async (item: Item, html: string, updates: Record<string, unknown> = {}) => {
    if (option("expect-updated") !== undefined && option("expect-updated") !== item.updated_at) throw new Error("Revision conflict. This item changed on the server; read it again and reconcile the edit.");
    const changed = html !== (item.description_html ?? "");
    if (!changed && !Object.keys(updates).length) return { ...receipt(item, positionals[0], []), ...bodyVerification(html) };
    const current = await client.request<{ updated_at: string }>("GET", `${itemPath(item)}?fields=updated_at`);
    if (current.updated_at !== item.updated_at) throw new Error("Revision conflict. This item changed on the server; read it again and reconcile the edit.");
    const saved = validItem(await client.request<Item>("PATCH", itemPath(item), { ...updates, ...(changed ? { description_html: html } : {}) }));
    const canonical = typeof saved.description_html === "string" ? saved.description_html
      : (await client.request<Item>("GET", itemPath(item))).description_html ?? "";
    if (!equivalentHtml(html, canonical)) throw new Error(`Item ${positionals[0]} was written but description verification failed. Inspect it before retrying.`);
    if (changed && bodyActivity) {
      try { await bodyActivity(item, item.description_html ?? "", canonical); }
      catch (error) { throw new Error(`Item ${positionals[0]} body was saved, but its signed activity failed. Inspect activities before retrying; do not repeat the body edit. ${error instanceof Error ? error.message : "Unknown error"}`); }
    }
    return { ...receipt(saved, positionals[0], [...Object.keys(updates), ...(changed ? ["description"] : [])]), ...bodyVerification(html) };
  };

  async function run(command: string, inputText?: string): Promise<Result | undefined> {
    if (command === "projects") return { metadata: { projects: (await projects()).map(({ name, identifier }) => ({ name, identifier })) } };
    if (command === "states" || command === "labels") {
      const rows = await catalog((await project(positionals[0])).id, command);
      return { metadata: { [command]: rows.map(({ id, name }) => ({ id, name })) } };
    }
    if (command === "types") {
      const rows = await catalog((await project(positionals[0])).id, "work-item-types");
      return { metadata: { types: rows.map(({ id, name, is_default, description, logo_props }) => ({ id, name, ...(description ? { description } : {}), ...(logo_props?.color ? { color: logo_props.color } : {}), ...(is_default ? { default: true } : {}) })) } };
    }
    if (command === "type-create" || command === "type-update" || command === "type-delete") {
      const selected = await project(positionals[0]);
      let path = `projects/${uuid(selected.id)}/work-item-types/`;
      let logoProps: Named["logo_props"];
      if (command !== "type-create") {
        const type = oneNamed(await client.all<Named>(path), positionals[1], "Type");
        logoProps = type.logo_props;
        path += `${uuid(type.id)}/`;
        if (command === "type-delete") {
          if (type.is_default) throw new Error("Set another default before removing this type.");
          await client.request("DELETE", path);
          return { metadata: { project: selected.identifier, id: type.id, name: type.name, removed: true } };
        }
      }
      const name = option("name")?.trim();
      const saved = await client.request<Named>(command === "type-create" ? "POST" : "PATCH", path, {
        ...(name ? { name } : {}),
        ...(values.description !== undefined ? { description: option("description")!.trim() } : {}),
        ...(values.color ? { logo_props: { ...logoProps, color: option("color") } } : {}),
        ...(values.default ? { is_default: true } : {}),
      });
      return { metadata: { project: selected.identifier, id: saved.id, name: saved.name, default: saved.is_default } };
    }
    if (command === "unarchive") {
      const selected = await project(positionals[0]);
      const itemId = uuid(positionals[1]);
      await client.request("DELETE", `projects/${selected.id}/work-items/${itemId}/archive/`);
      return { metadata: { project: selected.identifier, id: itemId, archived: false } };
    }
    if (command === "create" || command === "list") {
      const selected = await project(positionals[0]);
      const path = `projects/${selected.id}/work-items/`;
      if (command === "create") {
        const body = await fields(selected.id);
        if (inputText !== undefined) body.description_html = toHtml(inputText);
        const saved = validItem(await client.request<Item>("POST", path, body));
        if (typeof body.description_html === "string" && !equivalentHtml(body.description_html, saved.description_html ?? "")) {
          throw new Error(`Created ${selected.identifier}-${saved.sequence_id}, but body verification failed. Inspect before retrying.`);
        }
        return { metadata: { ...receipt(saved, `${selected.identifier}-${saved.sequence_id}`),
          ...(typeof body.description_html === "string" ? bodyVerification(body.description_html) : {}) } };
      }
      const [states, labels, types, rows, parent] = await Promise.all([
        catalog(selected.id, "states"), catalog(selected.id, "labels"),
        catalog(selected.id, "work-item-types"),
        client.all<Item>(`${path}?fields=id,project,sequence_id,name,updated_at,state,labels,priority,parent,type_id,creation_attribution,body_edit_attribution`),
        option("parent") === undefined ? undefined : parentId(option("parent")!, selected.id),
      ]);
      const state = option("state") === undefined ? undefined : oneNamed(states, option("state")!, "State").id;
      const type = option("type") === undefined ? undefined
        : option("type") === "none" ? null : oneNamed(types, option("type")!, "Type").id;
      const label = option("label") === undefined ? undefined : oneNamed(labels, option("label")!, "Label").id;
      const priorityFilter = option("priority") === undefined ? undefined : priority(option("priority")!);
      const matches = rows.filter(row => (state === undefined || row.state === state)
        && (type === undefined || itemTypeId(row) === type)
        && (label === undefined || row.labels.includes(label)) && (parent === undefined || row.parent === parent)
        && (priorityFilter === undefined || Number(row.priority) === priorityFilter)
        && (option("search") === undefined || row.name.toLowerCase().includes(option("search")!.toLowerCase())));
      const known = new Map<string, string | null>(rows.map(row => [row.id, `${selected.identifier}-${row.sequence_id}`]));
      const items = [];
      for (const row of matches.slice(0, Number(option("limit") ?? 50))) {
        const identifier = known.get(row.id)!;
        const rowType = itemTypeId(row);
        items.push({ identifier, title: row.name, creation_attribution: row.creation_attribution,
          body_edit_attribution: row.body_edit_attribution,
          state: states.find(state => state.id === row.state)?.name ?? row.state,
          type: types.find(t => t.id === rowType)?.name ?? rowType,
          labels: row.labels.map(id => labels.find(label => label.id === id)?.name ?? id),
          priority: Number(row.priority), parent: await parentIdentifier(row, identifier, known) });
      }
      return { metadata: { matched: matches.length, shown: items.length, items } };
    }
    if (!["get", "update", "comments", "body-history", "archive", "delete"].includes(command)) return;
    const item = await getItem(positionals[0]);
    const path = itemPath(item);
    if ((command === "update" || command === "delete") && option("expect-updated") !== undefined && option("expect-updated") !== item.updated_at) {
      throw new Error("Revision conflict. This item changed on the server; read it again and reconcile the edit.");
    }
    if (command === "get") {
      const [states, labels, types, parent] = await Promise.all([
        catalog(item.project, "states"), catalog(item.project, "labels"),
        catalog(item.project, "work-item-types"), parentIdentifier(item, positionals[0]),
      ]);
      const rowType = itemTypeId(item);
      return { metadata: { ...receipt(item, positionals[0]),
        state: states.find(state => state.id === item.state)?.name ?? item.state,
        type: types.find(t => t.id === rowType)?.name ?? rowType,
        labels: item.labels.map(id => labels.find(label => label.id === id)?.name ?? id), priority: Number(item.priority), parent },
        markdown: toMarkdown(item.description_html ?? "") };
    }
    if (command === "update") {
      const body = await fields(item.project, item);
      if (inputText !== undefined) return { metadata: await saveBody(item, toHtml(inputText), body) };
      if (!Object.keys(body).length) throw new Error("update requires at least one field option");
      const saved = validItem(await client.request<Item>("PATCH", path, body));
      return { metadata: receipt(saved, positionals[0], Object.keys(body)) };
    }
    if (command === "body-history") {
      const rows = await client.all<Activity>(`${path}activities/?expand=actor&fields=id,field,verb,created_at,epoch,actor,signature,diff`);
      const edits = rows.filter(row => row.field === "description" && row.verb === "updated").map(row => ({
        id: row.id, actor_id: row.actor?.id ?? null, display_name: row.actor?.display_name ?? null,
        at: row.epoch == null ? row.created_at : new Date(row.epoch * 1000).toISOString(),
        signature: row.signature, diff: row.diff,
      }));
      return { metadata: { item: positionals[0], edits } };
    }
    if (command === "comments") {
      const rows = await client.all<Comment>(`${path}comments/`);
      return { comments: rows.map(row => ({ id: row.id, created_at: row.created_at, actor: row.actor,
        creation_attribution: row.creation_attribution, edit_attribution: row.edit_attribution, body: toMarkdown(row.comment_html) })) };
    }
    if (command === "archive") {
      const archived = await client.request<{ archived_at?: string }>("POST", `${path}archive/`);
      return { metadata: { item: positionals[0], id: item.id, archived: true, ...(archived?.archived_at ? { archived_at: archived.archived_at } : {}) } };
    }
    await client.request("DELETE", path);
    return { metadata: { item: positionals[0], deleted: true } };
  }
  return { run, getItem, saveBody, bodyVerification };
}
