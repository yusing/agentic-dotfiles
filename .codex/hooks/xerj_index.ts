import * as fs from "fs";
import * as path from "path";
import { additionalContext } from "./lib/hook_response.ts";
import { asString, handleVersion, isRecord, programArgs, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { tryWithLockedFile } from "./lib/locked_state.ts";
import { digest } from "./lib/session_scope.ts";

const VERSION = "2.3.0";
const LOCAL_NODE = "http://localhost:9200";
const WATCH_IDLE_TIMEOUT = "30m";

// Detach the workers from the hook's pipes and, where available, process group.
const START_INDEX = `
if ! command -v xerj >/dev/null 2>&1; then
  export PATH="$PATH:$HOME/.local/share/mise/shims"
  command -v xerj >/dev/null 2>&1 || exit 1
fi
detach() {
  if command -v setsid >/dev/null 2>&1; then set -- setsid "$@"; fi
  nohup "$@" </dev/null >/dev/null 2>&1 &
}
export TOKIO_WORKER_THREADS=1
worker=$1
state_root=$2
sweep=$3
shift 3
detach "$worker" --index "$state_root" "$@"
if [ "$sweep" = yes ]; then detach "$worker" --prune "$state_root"; fi
`;

const RUN_INDEX = `
log=$1
watch_timeout=$2
root=$3
shift 3
exec >/dev/null 2>"$log"
run_cmd() {
  if command -v ionice >/dev/null 2>&1; then set -- ionice -c3 "$@"; fi
  if command -v nice >/dev/null 2>&1; then set -- nice -n 15 "$@"; fi
  if [ -n "$watch_timeout" ] && command -v timeout >/dev/null 2>&1; then
    timeout "$watch_timeout" "$@"
    rc=$?
    [ "$rc" -eq 124 ] && return 0
    return "$rc"
  fi
  exec "$@"
}
run_cmd xerj autoindex "$root" "$@"
`;

const DIAGNOSTIC_ERROR_RE = /(?:\bfailed\b|\berror:|could not remove|flood stage|write block)/i;
const WEDGED_JOURNAL_RE = /(?:group claimed twice|Function not implemented \(os error 38\))/;
const STALE_CONFIG_RE = /autoindex execution configuration changed since the committed generation/i;
const SCHEMA_EVOLUTION_RE = /requires unsupported dataset\/schema evolution/i;
const MAX_JOURNAL_BYTES = 128 * 1024 * 1024;

function readLogTail(logPath: string, maxBytes = 8192): string {
  if (!fs.existsSync(logPath)) return "";
  try {
    const stat = fs.statSync(logPath);
    if (stat.size === 0) return "";
    const len = Math.min(stat.size, maxBytes);
    const fd = fs.openSync(logPath, "r");
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, stat.size - len);
      return buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function hasIndexDiagnostics(tail: string): boolean {
  if (!tail) return false;
  return tail.split("\n").some((line) => DIAGNOSTIC_ERROR_RE.test(line));
}

function checkoutPrefix(root: string): string {
  return `repo${digest(root).slice(0, 20)}`;
}

function resolveIndexRoot(toplevel: string, gitDir: string, gitCommonDir: string): { root: string; sharedWorktree: boolean } {
  const resolvedTop = fs.realpathSync(toplevel);
  if (gitDir !== gitCommonDir && path.basename(gitCommonDir) === ".git") {
    const primary = path.dirname(gitCommonDir);
    if (fs.existsSync(path.join(primary, ".git"))) {
      return { root: fs.realpathSync(primary), sharedWorktree: true };
    }
  }
  return { root: resolvedTop, sharedWorktree: false };
}

function removeWorktreeIndex(root: string, state: string): number {
  if (fs.existsSync(path.join(root, ".git"))) return 0;
  const reportPath = path.join(state, "remove.json");
  const result = runCommand([
    "sh", "-c", 'report=$1; shift; xerj autoindex remove "$@" >"$report" 2>/dev/null',
    "sh", reportPath, "--prefix", checkoutPrefix(root), "--state-dir", state,
    "--url", LOCAL_NODE, "--uncataloged", "--yes", "--disable-feedback",
  ]);
  let removed = result.status === 0;
  if (fs.existsSync(reportPath)) {
    if (result.status === 1) {
      try {
        const report: unknown = JSON.parse(fs.readFileSync(reportPath, "utf8"));
        removed = isRecord(report) && report.action === "autoindex-remove" && report.empty === true;
      } catch {
        // An invalid or absent report isn't evidence that cleanup finished.
      }
    }
    fs.unlinkSync(reportPath);
  }
  if (removed) {
    fs.unlinkSync(path.join(state, "worktree-root"));
    fs.rmSync(path.join(state, "index.log"), { force: true });
    return 0;
  }
  fs.appendFileSync(path.join(state, "index.log"),
    "XERJ could not remove the index for this deleted worktree; will retry on session start.\n");
  return result.status;
}

function pruneWorktreeIndexes(stateRoot: string): void {
  if (!fs.existsSync(stateRoot)) return;
  for (const prefix of fs.readdirSync(stateRoot)) {
    const state = path.join(stateRoot, prefix);
    const registration = path.join(state, "worktree-root");
    if (!fs.existsSync(registration)) continue;
    try {
      tryWithLockedFile(path.join(state, ".lifecycle.lock"), () => {
        if (!fs.existsSync(registration)) return 0;
        const root = fs.readFileSync(registration, "utf8");
        if (!path.isAbsolute(root) || checkoutPrefix(root) !== prefix) return 0;
        return removeWorktreeIndex(root, state);
      });
    } catch {
      // One unreadable or concurrently removed registration must not stop pruning.
    }
  }
}

function indexCheckout(stateRoot: string, root: string): number {
  const state = path.join(stateRoot, checkoutPrefix(root));
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  return tryWithLockedFile(path.join(state, ".lifecycle.lock"), () => {
    if (!fs.existsSync(path.join(root, ".git"))) return 0;
    const logPath = path.join(state, "index.log");
    const journalPath = path.join(state, "journal.ndjson");
    const logTail = readLogTail(logPath);
    let journalBloated = false;
    try {
      journalBloated = fs.statSync(journalPath).size > MAX_JOURNAL_BYTES;
    } catch {
      // Missing or unreadable journal.
    }
    if (WEDGED_JOURNAL_RE.test(logTail) || STALE_CONFIG_RE.test(logTail) || SCHEMA_EVOLUTION_RE.test(logTail) || journalBloated) {
      runCommand([
        "xerj", "autoindex", "remove", "--prefix", checkoutPrefix(root),
        "--state-dir", state, "--url", LOCAL_NODE,
        "--uncataloged", "--yes", "--disable-feedback",
      ]);
      fs.rmSync(path.join(state, "journal.ndjson"), { force: true });
      fs.rmSync(path.join(state, "sync-snapshots"), { recursive: true, force: true });
      fs.rmSync(logPath, { force: true });
    }
    const args = ["--prefix", checkoutPrefix(root), "--state-dir", state,
      "--url", LOCAL_NODE, "--no-graph", "--no-semantic",
      "--workers", "1", "--pdf-workers", "1",
      "--exclude", "*.lock", "--exclude", "**/testdata/**", "--exclude", "**/fixtures/**", "--exclude", "**/.worktrees/**",
      "--quiet", "--yes", "--disable-feedback"];
    // XERJ refuses to watch a folder that contains its own journal.
    const watch = !state.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
    if (watch) args.push("--watch");
    const result = runCommand([
      "sh", "-c", RUN_INDEX, "sh", logPath, watch ? WATCH_IDLE_TIMEOUT : "", root, ...args,
    ]);
    return result.status;
  }) ?? 0;
}

function indexTarget(cwd: string): { root: string; sharedWorktree: boolean } | undefined {
  const git = runCommand([
    "git", "rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir",
  ], { cwd });
  if (git.status !== 0) return undefined;
  const gitPaths = git.stdout.split("\n");
  return resolveIndexRoot(
    gitPaths[0] ?? "",
    gitPaths[1] ?? "",
    gitPaths[2] ?? "",
  );
}

function main(): number {
  if (handleVersion(VERSION)) return 0;
  const args = programArgs();
  if (args[0] === "--index") return indexCheckout(args[1] ?? "", args[2] ?? "");
  if (args[0] === "--prune") {
    pruneWorktreeIndexes(args[1] ?? "");
    return 0;
  }

  const event = readEvent();
  if (!isRecord(event)) return 0;
  const antigravity = process.argv.includes("--antigravity");
  const workspaces = event.workspacePaths;
  const cwd = antigravity
    ? (Array.isArray(workspaces) ? asString(workspaces[0]) : undefined)
    : asString(event.cwd);
  const home = process.env.HOME;
  if (!cwd || !path.isAbsolute(cwd) || !home) return 0;

  const current = indexTarget(cwd);
  const changed = event.hook_event_name === "CwdChanged";
  const previousCwd = asString(event.previous_cwd);
  const previous = changed && previousCwd && path.isAbsolute(previousCwd) &&
    fs.existsSync(previousCwd) ? indexTarget(previousCwd) : undefined;
  if (!current) {
    if (previous) writeJson(additionalContext("No Git index applies in this directory.", "CwdChanged"));
    return 0;
  }
  const { root, sharedWorktree } = current;
  if (root === previous?.root) return 0;
  const prefix = checkoutPrefix(root);
  const stateRoot = path.join(fs.realpathSync(home), ".xerj", "agent-autoindex");
  const log = path.join(stateRoot, prefix, "index.log");
  const logTail = readLogTail(log);
  const diagnostics = hasIndexDiagnostics(logTail);
  const staleConfig = STALE_CONFIG_RE.test(logTail);
  const sweep = event.hook_event_name === "SubagentStart" ? "no" : "yes";
  const start = runCommand([
    "sh", "-c", START_INDEX, "sh", process.argv[1] ?? "", stateRoot, sweep, root,
  ], { cwd: home });
  if (start.status !== 0) return 0;

  const scope = sharedWorktree
    ? `Git checkout ${JSON.stringify(root)} (shared by worktree)`
    : `Git checkout ${JSON.stringify(root)}`;
  let context: string;
  if (staleConfig) {
    context = `Local XERJ index for ${scope} (prefix ${prefix}) failed due to changed autoindex configuration/fingerprint and is being reset and rebuilt; do not rely on it until rebuilding completes. Indexer diagnostics: ${JSON.stringify(log)}.`;
  } else {
    context = `Local XERJ prefix for ${scope}: ${prefix}.`;
    if (!changed) context += " Use xerj_search, xerj_def, or xerj_references with this prefix for fast symbol/code lookup (index may still be building).";
    if (diagnostics) context += ` Indexer diagnostics: ${JSON.stringify(log)}.`;
  }
  if (antigravity) {
    writeJson({ injectSteps: [{ systemMessage: { systemMessage: context } }] });
  } else {
    writeJson(additionalContext(context, asString(event.hook_event_name) ?? "SessionStart"));
  }
  return 0;
}

runMain("xerj_index", main);
