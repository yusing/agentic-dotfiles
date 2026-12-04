import { exec, home, readTextFile } from "herdr";


// Use Bun's YAML parser rather than a second, partial configuration grammar.
// Values stay in memory, never in process arguments or mod storage.
const readConfig = `
try {
  const source = await Bun.file(Bun.argv[1]).text();
  const config = Bun.YAML.parse(source);
  if (typeof config?.base_url !== "string" || !config.base_url.trim() ||
      typeof config?.api_token !== "string" || !config.api_token.trim()) throw new Error();
  const url = new URL(config.base_url);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error();
  console.log(JSON.stringify({ source, base_url: config.base_url.trim().replace(/\\/+$/, ""), api_token: config.api_token.trim() }));
} catch {
  console.error("Cannot read ~/.config/op/config.yaml. Set base_url and api_token in valid YAML.");
  process.exit(1);
}`;

let cached, pending;
async function configuration() {
  // Always use the app host's configuration, including for remote spaces.
  const file = `${home()}/.config/op/config.yaml`;
  const fail = () => new Error("Cannot read ~/.config/op/config.yaml. Set base_url and api_token in valid YAML.");
  let source;
  try { source = await readTextFile(file); }
  catch { throw fail(); }
  if (source === null) throw fail();
  if (cached?.source === source) return cached;
  if (pending?.source === source) return pending.promise;
  const promise = (async () => {
    const result = await exec("bun", ["-e", readConfig, file]);
    if (result.code !== 0) throw fail();
    const config = JSON.parse(result.stdout);
    // Cache the text Bun actually parsed, even if the file changed after our read.
    cached = config;
    return config;
  })();
  pending = { source, promise };
  try { return await promise; }
  finally { if (pending?.promise === promise) pending = undefined; }
}

export async function query(path) {
  const config = await configuration();
  const api = new URL(`${config.base_url}/api/v3/`);
  const url = new URL(path, api.href);
  if (url.origin !== api.origin || !url.pathname.startsWith(api.pathname) || url.username || url.password) {
    throw new Error("OpenProject returned a link outside the configured service");
  }
  const response = await fetch(url.href, {
    headers: { Authorization: `Bearer ${config.api_token}`, Accept: "application/hal+json" },
  });
  if (!response.ok) throw new Error(`OpenProject request failed (HTTP ${response.status})`);
  return response.json();
}

export function workItem(item) {
  return {
    identifier: String(item.id), reference: item.displayId ?? `#${item.id}`, title: item.subject,
    state: item._links?.status?.title, priority: item._links?.priority?.title,
    type: item._links?.type?.title, assignee: item._links?.assignee?.title,
    parent: item._links?.parent?.title, description: item.description?.raw,
  };
}
