import * as fs from "fs";
import * as path from "path";
import { additionalContext } from "./lib/hook_response.ts";
import { asString, handleVersion, isRecord, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { digest } from "./lib/session_scope.ts";

const VERSION = "1.0.0";

// XERJ owns the watcher lock. Detach it from the hook's pipes and, where
// available, from the client's process group.
const START_INDEX = `
if ! command -v xerj >/dev/null 2>&1; then
  export PATH="$PATH:$HOME/.local/share/mise/shims"
  command -v xerj >/dev/null 2>&1 || exit 1
fi
set -- xerj autoindex "$@"
if command -v setsid >/dev/null 2>&1; then set -- setsid "$@"; fi
export TOKIO_WORKER_THREADS=2
nohup "$@" </dev/null >/dev/null 2>&1 &
`;

function main(): number {
  if (handleVersion(VERSION)) return 0;
  const event = readEvent();
  if (!isRecord(event)) return 0;
  const antigravity = process.argv.includes("--antigravity");
  const devin = process.argv.includes("--devin");
  const workspaces = event.workspacePaths;
  const cwd = antigravity
    ? (Array.isArray(workspaces) ? asString(workspaces[0]) : undefined)
    : (asString(event.cwd) ?? (devin ? process.env.DEVIN_PROJECT_DIR ?? process.cwd() : undefined));
  const home = process.env.HOME;
  if (!cwd || !path.isAbsolute(cwd) || !home) return 0;

  const git = runCommand(["git", "rev-parse", "--show-toplevel"], { cwd });
  if (git.status !== 0) return 0;
  const root = fs.realpathSync(git.stdout.slice(0, -1));
  const prefix = `repo${digest(root).slice(0, 20)}`;
  const state = path.join(fs.realpathSync(home), ".xerj", "agent-autoindex", prefix);
  const args = [root, "--prefix", prefix, "--state-dir", state, "--no-graph",
    "--workers", "2", "--pdf-workers", "1", "--quiet", "--yes", "--disable-feedback"];
  // XERJ will not watch a tree that contains its own journal, such as a
  // home-directory dotfiles checkout. Reconcile it once on session entry.
  if (!state.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) args.push("--watch");
  const start = runCommand(["sh", "-c", START_INDEX, "sh", ...args], { cwd: root });
  if (start.status !== 0) return 0;

  const context = `Local XERJ prefix for Git checkout ${JSON.stringify(root)}: ${prefix}. The index may still be building.`;
  if (antigravity) {
    writeJson({ injectSteps: [{ systemMessage: { systemMessage: context } }] });
  } else {
    writeJson(additionalContext(context, asString(event.hook_event_name) ?? "SessionStart"));
  }
  return 0;
}

runMain("xerj_index", main);
