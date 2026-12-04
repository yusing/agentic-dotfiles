import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { FILE_NAME, readTask, type Snapshot, type Task } from "./contract";

const VERSION = "1.1.1";
const DEBOUNCE_MS = 100;
const PARSE_RETRIES = 2;
const POLL_MS = 1000;
const help = `agent-work-watch ${VERSION}
Print agent task files as one JSON snapshot for the Herdr Work pane.

  agent-work-watch [--after TOKEN] [--timeout SECONDS]

Prints at once when the current state's token differs from TOKEN; otherwise
waits for a task file or dismissal marker to change, or for the timeout
(default 60 seconds), then prints. Pass the printed token back to wait for the
next change.

Task files: $XDG_STATE_HOME/agent-work/<client>-<session>[-n].json, else
~/.local/state/agent-work/. A marker of the same name in dismissed/ hides a task
until the task file is written again.
`;

interface Entry { name: string; mtime: bigint; size: bigint }

function list(directory: string): Entry[] {
  const entries: Entry[] = [];
  for (const name of readdirSync(directory)) {
    if (!name.endsWith(".json") || !FILE_NAME.test(name)) continue;
    try {
      const stat = lstatSync(join(directory, name), { bigint: true });
      if (stat.isFile()) entries.push({ name, mtime: stat.mtimeNs, size: stat.size });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function scan(dir: string, markers: string) {
  const files = list(dir), dismissed = list(markers);
  const metadata = [
    ...files.map(e => `${e.name}:${e.mtime}:${e.size}`),
    "/",
    ...dismissed.map(e => `${e.name}:${e.mtime}`),
  ].join("\n");
  const token = createHash("sha256").update(metadata).digest("hex");
  return { files, dismissed, token };
}

async function snapshot(dir: string, state: ReturnType<typeof scan>): Promise<Snapshot> {
  const markers = new Map(state.dismissed.map(e => [e.name, e.mtime]));
  const tasks: Task[] = [];
  for (const entry of state.files) {
    const file = entry.name.slice(0, -".json".length);
    // A marker dismisses only the task write it saw; a later write shows the task again.
    const dismissed = (markers.get(entry.name) ?? -1n) >= entry.mtime;
    const updated = Number(entry.mtime / 1_000_000n);
    let text: string;
    try { text = readFileSync(join(dir, entry.name), "utf8"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    for (let attempt = 0; ; attempt++) {
      try { tasks.push(readTask(file, JSON.parse(text), updated, dismissed)); break; } catch {
        // Agents rewrite task files in place; give a partial write time to finish.
        if (attempt === PARSE_RETRIES) {
          tasks.push({ ...readTask(file, null, updated, dismissed), problem: "not valid JSON" });
          break;
        }
        await sleep(150);
        try { text = readFileSync(join(dir, entry.name), "utf8"); } catch { /* reported as invalid on the last attempt */ }
      }
    }
  }
  return { version: 1, token: state.token, dir, tasks };
}

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2), strict: true, options: {
    after: { type: "string" }, timeout: { type: "string" }, help: { type: "boolean" }, version: { type: "boolean" } } });
  if (values.version) { console.log(VERSION); return; }
  if (values.help) { console.log(help); return; }
  // Herdr cannot cancel a call, so a short wait bounds the ones an abandoned pane leaves.
  const timeout = Number(values.timeout ?? 60);
  if (!Number.isFinite(timeout) || timeout < 0 || timeout > 590) throw new Error("--timeout must be 0-590 seconds");
  const dir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "agent-work");
  const markers = join(dir, "dismissed");
  mkdirSync(markers, { recursive: true, mode: 0o700 });

  // Watch before the first scan so a change after it always wakes the wait.
  let dirty = false, wake = () => {};
  const notify = () => { dirty = true; wake(); };
  let tasksWatcher: FSWatcher | undefined;
  let markersWatcher: FSWatcher | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  try {
    try {
      tasksWatcher = watch(dir, notify);
      markersWatcher = watch(markers, notify);
    } catch (e) {
      // Exhausted inotify instances or watches: rescan the metadata instead.
      if (!["EMFILE", "ENOSPC"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      poll = setInterval(notify, POLL_MS);
    }
    const deadline = Date.now() + timeout * 1000;
    for (;;) {
      dirty = false;
      const state = scan(dir, markers);
      const remaining = deadline - Date.now();
      if (state.token !== values.after || remaining <= 0) {
        process.stdout.write(`${JSON.stringify(await snapshot(dir, state))}\n`);
        return;
      }
      if (!dirty) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, remaining);
          wake = () => { clearTimeout(timer); resolve(); };
        });
        wake = () => {};
      }
      await sleep(DEBOUNCE_MS);
    }
  } finally {
    if (tasksWatcher !== undefined) tasksWatcher.close();
    if (markersWatcher !== undefined) markersWatcher.close();
    if (poll !== undefined) clearInterval(poll);
  }
}

try { await main(); } catch (e) {
  console.error(`agent-work-watch: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
