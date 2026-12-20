export type Credentials = { origin: string; workspace: string; api_key: string };

export const TIMEOUT_MS = 30_000;
const MAX_RATE_RETRIES = 3;
const MAX_RATE_WAIT_MS = 120_000;

export class ClientError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function transferURL(value: string, base?: string): URL {
  try {
    const url = new URL(value, base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error();
    return url;
  } catch {
    throw new ClientError("Invalid transfer URL; expected HTTP(S) without credentials.");
  }
}

export function credentials(value: unknown): Credentials {
  if (!record(value) || typeof value.origin !== "string" || typeof value.workspace !== "string" ||
      !value.workspace.trim() || typeof value.api_key !== "string" || !value.api_key.trim() ||
      /[\r\n]/.test(value.api_key)) {
    throw new ClientError("Invalid Plane credentials; expected origin, workspace, and api_key strings.");
  }
  let url: URL;
  try {
    url = transferURL(value.origin);
  } catch {
    throw new ClientError("Invalid Plane credentials origin.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  if ((url.protocol !== "https:" && !loopback) || url.pathname !== "/" || url.search || url.hash) {
    throw new ClientError("Plane origin must be HTTPS, or loopback HTTP, without a path or query.");
  }
  pathSegment(value.workspace);
  return { origin: url.origin, workspace: value.workspace, api_key: value.api_key };
}

export function pathSegment(value: string): string {
  if (!value || value === "." || value === "..") throw new ClientError("Invalid empty or relative path segment.");
  try {
    return encodeURIComponent(value);
  } catch {
    throw new ClientError("Invalid path segment.");
  }
}

function resetDelay(headers: Headers): number | undefined {
  const raw = headers.get("x-ratelimit-reset");
  if (raw === null || !raw.trim()) return undefined;
  const epoch = Number(raw);
  return Number.isFinite(epoch) && epoch >= 0 ? Math.max(0, epoch * 1000 - Date.now()) : undefined;
}

function retryDelay(headers: Headers, attempt: number): number {
  const retry = headers.get("retry-after");
  if (retry !== null) {
    if (/^\d+(?:\.\d+)?$/.test(retry.trim())) return Number(retry) * 1000;
    const date = Date.parse(retry);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  return resetDelay(headers) ?? 1000 * 2 ** attempt;
}

async function rateWait(delay: number, label: string): Promise<void> {
  if (!Number.isFinite(delay) || delay > MAX_RATE_WAIT_MS) {
    throw new ClientError(`${label}: rate limit wait exceeds 120 seconds; retry later.`);
  }
  if (delay <= 0) return;
  await (typeof Bun !== "undefined" ? Bun.sleep(delay) : new Promise<void>(resolve => setTimeout(resolve, delay)));
}

export class PlaneNetwork {
  readonly #credentials: Credentials;
  readonly #base: string;
  readonly #headers: Record<string, string>;
  #notBefore = 0;

  constructor(config: Credentials, headers: Record<string, string> = {}) {
    this.#credentials = credentials(config);
    this.#base = `${this.#credentials.origin}/api/v1/workspaces/${pathSegment(this.#credentials.workspace)}/`;
    this.#headers = { ...headers };
  }

  protected url(path: string): URL {
    try {
      if (!path || path.startsWith("/") || path.includes("\\") || path.includes("#")) throw new Error();
      const url = new URL(path, this.#base);
      if (!url.href.startsWith(this.#base) || url.username || url.password) throw new Error();
      return url;
    } catch {
      throw new ClientError("Invalid Plane API path; expected a workspace-relative path.");
    }
  }

  protected async api<T>(method: string, path: string, read: (response: Response) => Promise<T>, body?: unknown, allowRedirect = false): Promise<T> {
    const url = this.url(path);
    const label = `${method} ${url.pathname.slice(new URL(this.#base).pathname.length)}`;
    for (let attempt = 0; ; attempt++) {
      await rateWait(Math.max(0, this.#notBefore - Date.now()), label);
      this.#notBefore = 0;
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          method, redirect: "manual", signal,
          headers: { ...this.#headers, "x-api-key": this.#credentials.api_key, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const reset = resetDelay(response.headers);
        if (response.headers.get("x-ratelimit-remaining") === "0" && reset !== undefined) this.#notBefore = Date.now() + reset;
        if (response.status === 429 && attempt < MAX_RATE_RETRIES) {
          await response.body?.cancel();
          this.#notBefore = 0;
          await rateWait(retryDelay(response.headers, attempt), `${label}: HTTP 429`);
          continue;
        }
        const redirect = [301, 302, 303, 307, 308].includes(response.status);
        if (!response.ok && !(allowRedirect && redirect)) {
          await response.body?.cancel();
          throw new ClientError(`${label}: HTTP ${response.status}${redirect ? " unexpected redirect" : ""}.`, response.status);
        }
        return await read(response);
      } catch (error) {
        if (error instanceof ClientError) throw error;
        const uncertainty = ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) ? "" : "; outcome unknown";
        throw new ClientError(`${label}: ${signal.aborted ? "request timed out" : "request failed"}${uncertainty}.`);
      }
    }
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.api(method, path, async (response) => {
      if (response.status === 204) return undefined as T;
      try {
        return await response.json() as T;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new ClientError(`${method} ${this.url(path).pathname.slice(new URL(this.#base).pathname.length)}: HTTP ${response.status} invalid JSON response.`);
      }
    }, body);
  }

  async all<T>(path: string): Promise<T[]> {
    const url = this.url(path);
    url.searchParams.set("per_page", "100");
    url.searchParams.delete("cursor");
    const results: T[] = [];
    const cursors = new Set<string>();
    for (;;) {
      const page = await this.request<unknown>("GET", url.href.slice(this.#base.length));
      if (Array.isArray(page)) return [...results, ...page] as T[];
      if (record(page) && Array.isArray(page.results) && page.next_page_results === undefined && results.length === 0) {
        return [...page.results] as T[];
      }
      if (!record(page) || !Array.isArray(page.results) || typeof page.next_page_results !== "boolean") {
        throw new ClientError("GET collection: invalid pagination response.");
      }
      results.push(...page.results as T[]);
      if (!page.next_page_results) return results;
      if (typeof page.next_cursor !== "string" || !page.next_cursor.trim() || cursors.has(page.next_cursor)) {
        throw new ClientError("GET collection: invalid or repeated pagination cursor.");
      }
      cursors.add(page.next_cursor);
      url.searchParams.set("cursor", page.next_cursor);
    }
  }

}
