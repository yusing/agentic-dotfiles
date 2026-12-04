import { query, workItem } from "./api.js";

export const provider = {
  id: "openproject",
  title: "OpenProject",
  itemsLabel: "Work packages",

  async projects() {
    const projects = [];
    for (let page = 1; ; page++) {
      const result = await query(`projects?pageSize=100&offset=${page}`);
      projects.push(...result._embedded.elements.map(project => ({
        identifier: String(project.id), name: project.name, code: project.identifier,
      })));
      if (!result.count || projects.length >= result.total) return projects;
    }
  },

  async list(project, limit, search = "", previous) {
    // Reuse complete pages when scrolling grows a cached prefix. Refreshes
    // receive no prefix and revalidate all loaded pages from the beginning.
    const items = previous?.items.slice(0, Math.floor(previous.items.length / 100) * 100) ?? [];
    let matched = 0;
    for (let page = items.length / 100 + 1; items.length < limit; page++) {
      const params = new URLSearchParams({ pageSize: "100", offset: String(page), sortBy: JSON.stringify([["id", "asc"]]) });
      if (search.trim()) {
        // Supplying filters replaces the API's default open-status scope.
        params.set("filters", JSON.stringify([
          { status_id: { operator: "o", values: null } },
          { subjectOrId: { operator: "**", values: [search.trim()] } },
        ]));
      }
      const result = await query(`projects/${encodeURIComponent(project)}/work_packages?${params}`);
      items.push(...result._embedded.elements.map(workItem));
      matched = result.total;
      if (!result.count || items.length >= matched) break;
    }
    return { items: items.slice(0, limit), matched };
  },

  async get(identifier) {
    return workItem(await query(`work_packages/${encodeURIComponent(identifier)}`));
  },

  async comments(identifier) {
    const comments = [], authors = new Map();
    let path = `work_packages/${encodeURIComponent(identifier)}/activities`;
    while (path) {
      const result = await query(path);
      for (const activity of result._embedded.elements) {
        const body = activity.comment?.raw;
        if (!body?.trim()) continue;
        const user = activity._links?.user;
        let author = user?.title ?? activity._embedded?.user?.name;
        if (!author && user?.href) {
          if (!authors.has(user.href)) authors.set(user.href, (await query(user.href)).name);
          author = authors.get(user.href);
        }
        comments.push({ id: String(activity.id), body, author, created_at: activity.createdAt });
      }
      path = result._links?.nextByOffset?.href ?? result._links?.next?.href;
    }
    return comments;
  },
};
