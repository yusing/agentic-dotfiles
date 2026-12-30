import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  lstatSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

declare function flock(fd: number, operation: number): number;

const VERSION = "2.0.2";
const DEFAULT_IMAGE = "docker.io/yusing/mekugi-dev:latest";
const DEFAULT_TTL = "4h";
const DEFAULT_REMOTE_DIR = "$HOME/workspace";
const DEFAULT_DELETE_DELAY_SEC = 300;
const LOCK_EX = 2;
const LOCK_UN = 8;
const PRECOMMIT_CHANGED_EXIT = 42;
const MAX_BUFFER = 64 * 1024 * 1024;
const COOLDOWN_RE = /still cooling down|not signed in to Docker/i;

const HELP = [
  "sbx-wt " + VERSION + " - edit locally, build in Docker Cloud Sandbox",
  "Files sync automatically. Generated edits come back; ignored caches stay remote.",
  "",
  "Usage:",
  "  sbx-wt up [--large] [--keep]       start or reuse a sandbox",
  "  sbx-wt exec <cmd...>               run in SBX, e.g. 'just fmt && just test'",
  "  sbx-wt git <command> [args...]     run commit hooks remotely, sign locally",
  "  sbx-wt kantei <args...>            sync, then review on the host",
  "  sbx-wt recipes                     list project recipes",
  "  sbx-wt <recipe> [args...]          run a recipe (starts a sandbox if needed)",
  "  sbx-wt status                      show this worktree's sandbox binding",
  "  sbx-wt down [--now]                stop KEEP or delete after a grace period",
  "  sbx-wt --version | --help",
  "",
  "Project settings (.sbx-wt.json):",
  '  {"recipes":{"build":{"runner":"just","artifacts":["bin/tool"]}}}',
  "  runner: make, just or shadowtree. target defaults to the recipe name.",
  "  artifacts: files to copy back. local: trusted host target after copy.",
  "  Recipes with a local target reject sandbox source edits.",
  "  native: match host OS and architecture; start large if unbound.",
  "  Top-level hookOutputs allows extra pre-commit files or directories.",
  "",
  "Lifecycle:",
  "  Other up options: --ttl " + DEFAULT_TTL + ", --name <slug>, --image <ref>, --no-prep.",
  "  Default image: " + DEFAULT_IMAGE + ". History starts at HEAD.",
  "  Switching names stops the previous sandbox after sync. Its TTL still applies.",
  "  down stops KEEP; otherwise it deletes in " + String(DEFAULT_DELETE_DELAY_SEC / 60) + " minutes (--now: immediately).",
  "  exec, git and kantei cancel the timer. Running a recipe renews it.",
  "",
  "Recovery and hook integration:",
  "  sbx-wt push [--force]              --force overwrites remote edits",
  "  sbx-wt pull <path...>              overwrite local paths from the sandbox",
  "  sbx-wt pre-commit                  standalone check for existing Git hooks",
].join("\n");

interface StoredState {
  version: number;
  name: string;
  image: string;
  size: string;
  ttl: string;
  keep: boolean;
  remoteDir: string;
  lastTree: string;
  headTree: string;
  createdAt: string;
  // Version 1 bindings only recorded the working and HEAD trees.
  staged?: string;
  conflicts?: string;
  head?: string;
  branch?: string;
  deleteAfter?: string;
  deleteToken?: string;
  deletePid?: number;
}

interface SbxState extends StoredState {
  staged: string;
  conflicts: string;
  head: string;
  branch: string;
}

interface PendingDelete {
  name: string;
  token: string;
  deleteAfter: string;
  stateFile: string;
  pid: number;
}

interface RepoContext {
  repoRoot: string;
  stateDir: string;
  stateFile: string;
  lockFile: string;
}

interface SandboxEntry {
  name: string;
  id?: string;
  status?: string;
}

interface CmdResult {
  status: number;
  stdout: string;
  stderr: string;
}

function sbxBin(): string {
  return process.env.SBX_BIN || "sbx";
}

function remoteDirDefault(): string {
  return process.env.SBX_WT_REMOTE_DIR || DEFAULT_REMOTE_DIR;
}

function cacheDir(): string {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "sbx-wt");
}

function controlLockPath(): string {
  return join(cacheDir(), "control.lock");
}

function pendingDeletePath(name: string): string {
  return join(cacheDir(), "pending", encodeURIComponent(name) + ".json");
}

function deleteDelaySec(): number {
  const raw = process.env.SBX_WT_DELETE_DELAY_SEC;
  if (raw === undefined || raw === "") return DEFAULT_DELETE_DELAY_SEC;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error("sbx-wt: invalid SBX_WT_DELETE_DELAY_SEC: " + raw);
  }
  return n;
}

function formatDelay(sec: number): string {
  if (sec >= 60 && sec % 60 === 0) return String(sec / 60) + "m";
  return String(sec) + "s";
}

function killPid(pid: number): void {
  if (!pid || pid <= 0) return;
  spawnSync("sh", ["-c", 'kill -TERM "$1" 2>/dev/null || true', "--", String(pid)], {
    stdio: "ignore",
  });
}

function clearPendingDeleteLocked(name: string): void {
  const path = pendingDeletePath(name);
  if (!existsSync(path)) return;
  let pid = 0;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as PendingDelete;
    pid = parsed.pid || 0;
  } catch {
    // Ignore malformed pending record.
  }
  rmSync(path, { force: true });
  if (pid > 0) killPid(pid);
}

function clearStateDeleteFields(ctx: RepoContext, state: SbxState): void {
  if (state.deleteAfter !== undefined || state.deleteToken !== undefined || state.deletePid !== undefined) {
    delete state.deleteAfter;
    delete state.deleteToken;
    delete state.deletePid;
    saveState(ctx, state);
  }
}

function cancelPendingDelete(name: string, ctx?: RepoContext, state?: SbxState): void {
  withFileLock(controlLockPath(), () => {
    clearPendingDeleteLocked(name);
  });
  if (ctx && state) {
    clearStateDeleteFields(ctx, state);
  }
}

function spawnReaper(name: string, token: string, delaySec: number): number {
  const reaperBody = [
    'sleep "$1" &',
    "child=$!",
    "trap 'kill \"$child\" 2>/dev/null || true; exit 0' TERM INT",
    'wait "$child" || exit 0',
    'exec "$2" __reap "$3" "$4"',
  ].join("\n");
  const launcher = [
    "if command -v setsid >/dev/null 2>&1; then",
    '  setsid sh -c "$1" -- "$2" "$3" "$4" "$5" </dev/null >/dev/null 2>&1 &',
    "else",
    '  nohup sh -c "$1" -- "$2" "$3" "$4" "$5" </dev/null >/dev/null 2>&1 &',
    "fi",
    'printf "%s\n" "$!"',
  ].join("\n");
  const res = runText(
    "sh",
    ["-c", launcher, "--", reaperBody, String(delaySec), process.execPath, name, token],
    tmpdir(),
  );
  if (res.status !== 0) {
    throw new Error("sbx-wt: failed to schedule delayed deletion: " + (res.stderr || res.stdout).trim());
  }
  const pid = Number(res.stdout.trim());
  return Number.isFinite(pid) && pid > 0 ? pid : 0;
}

function withFileLock<T>(lockPath: string, fn: () => T): T {
  mkdirSync(dirname(lockPath), { recursive: true });
  const fd = openSync(lockPath, "a");
  try {
    chmodSync(lockPath, 0o600);
  } catch {
    // Best-effort permission tightening.
  }
  if (flock(fd, LOCK_EX) !== 0) {
    closeSync(fd);
    throw new Error("sbx-wt: failed to acquire lock " + lockPath);
  }
  try {
    return fn();
  } finally {
    try {
      flock(fd, LOCK_UN);
    } catch {
      // Ignore unlock errors on exit.
    }
    closeSync(fd);
  }
}

function checkAuthCooldown(output: string): void {
  if (COOLDOWN_RE.test(output)) {
    throw new Error(
      "sbx-wt: Docker Cloud auth unavailable or cooling down; run 'sbx login' once ready.\n" +
        output.trim(),
    );
  }
}

function runText(
  cmd: string,
  args: string[],
  cwd?: string,
  index?: string,
): CmdResult {
  // Temporary indexes are plumbing, not user Git operations.
  const res = spawnSync(index ? "env" : cmd, index ? ["GIT_INDEX_FILE=" + index, cmd, "-c", "core.hooksPath=/dev/null", ...args] : args, {
    cwd: cwd ?? process.cwd(),
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
  if (res.error) {
    throw new Error("sbx-wt: failed to run " + cmd + ": " + res.error.message);
  }
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function runSbxText(args: string[]): CmdResult {
  const res = runText(sbxBin(), ["--cloud", "--no-input", ...args]);
  checkAuthCooldown(res.stderr + "\n" + res.stdout);
  return res;
}

function resolveRepoContext(): RepoContext {
  const top = runText("git", ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || !top.stdout.trim()) {
    throw new Error("sbx-wt: not inside a Git worktree");
  }
  const repoRoot = realpathSync(top.stdout.trim());
  const homeReal = realpathSync(homedir());
  if (repoRoot === homeReal) {
    throw new Error("sbx-wt: refusing to sync $HOME repository");
  }
  const gitPathRes = runText("git", ["rev-parse", "--git-path", "sbx-wt"], repoRoot);
  if (gitPathRes.status !== 0 || !gitPathRes.stdout.trim()) {
    throw new Error("sbx-wt: failed to resolve worktree git path");
  }
  const rawStateDir = gitPathRes.stdout.trim();
  const stateDir = isAbsolute(rawStateDir) ? rawStateDir : resolve(repoRoot, rawStateDir);
  return {
    repoRoot,
    stateDir,
    stateFile: join(stateDir, "state.json"),
    lockFile: join(stateDir, "lock"),
  };
}

function loadState(ctx: RepoContext): SbxState | undefined {
  if (!existsSync(ctx.stateFile)) return undefined;
  const raw = readFileSync(ctx.stateFile, "utf8");
  return currentState(JSON.parse(raw) as StoredState);
}

function currentState(s: StoredState): SbxState {
  return {
    version: s.version, name: s.name, image: s.image, size: s.size, ttl: s.ttl,
    keep: s.keep, remoteDir: s.remoteDir, lastTree: s.lastTree, headTree: s.headTree,
    createdAt: s.createdAt,
    staged: s.staged || "", conflicts: s.conflicts || "", head: s.head || "", branch: s.branch || "",
    deleteAfter: s.deleteAfter, deleteToken: s.deleteToken, deletePid: s.deletePid,
  };
}

function saveState(ctx: RepoContext, state: SbxState): void {
  mkdirSync(ctx.stateDir, { recursive: true });
  const tmp = ctx.stateFile + ".tmp." + String(process.pid);
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  renameSync(tmp, ctx.stateFile);
}

function assertNoSubmodules(repoRoot: string, tree: string): void {
  const ls = runText("git", ["ls-tree", "-r", tree], repoRoot);
  if (ls.status !== 0) {
    throw new Error("sbx-wt: git ls-tree failed: " + ls.stderr.trim());
  }
  const lines = ls.stdout.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("160000 ")) {
      throw new Error("sbx-wt: submodules (160000 gitlinks) are not supported: " + lines[i]);
    }
  }
}

function gitText(root: string, args: string[], index?: string): string {
  const res = runText("git", args, root, index);
  if (res.status !== 0) throw new Error("sbx-wt: git " + args[0] + ": " + res.stderr.trim());
  return res.stdout.trim();
}

interface Snapshot {
  tree: string;
  staged: string;
  conflicts: string;
  conflictObjects: string[];
  head: string;
  headTree: string;
  branch: string;
}

// Seed from the real index to preserve tracked ignored files and stat data.
function seedIndex(root: string, tempIndex: string): void {
  const index = gitText(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  if (existsSync(index)) copyFileSync(index, tempIndex);
}

function snapshotWorktree(root: string, state?: SbxState): Snapshot {
  const tmp = mkdtempSync(join(tmpdir(), "sbx-wt-idx-"));
  try {
    const tempIndex = join(tmp, "index");
    seedIndex(root, tempIndex);
    const index = runText("git", ["write-tree"], root, tempIndex);
    let staged = index.stdout.trim();
    let conflicts = "";
    let conflictObjects: string[] = [];
    if (index.status !== 0) {
      // Trees cannot represent merge stages. Preserve their objects and a
      // NUL-delimited index for update-index, plus the clean stage-0 tree.
      const unmerged = gitText(root, ["ls-files", "-u"]);
      if (!unmerged) throw new Error("sbx-wt: git write-tree: " + index.stderr.trim());
      const serialize = runText("bash", ["-eo", "pipefail", "-c", [
        "git ls-files -s -z | git hash-object -w --stdin",
        'export GIT_INDEX_FILE="$1"',
        "git diff --name-only --diff-filter=U -z | git -c core.hooksPath=/dev/null update-index --force-remove -z --stdin",
      ].join("\n"), "--", tempIndex], root);
      if (serialize.status !== 0) throw new Error("sbx-wt: cannot sync merge stages: " + serialize.stderr.trim());
      conflicts = serialize.stdout.trim();
      conflictObjects = unmerged.split("\n").map(line => line.split(" ")[1]);
      staged = gitText(root, ["write-tree"], tempIndex);
      seedIndex(root, tempIndex);
    }
    gitText(root, ["add", "-A"], tempIndex);
    const tree = gitText(root, ["write-tree"], tempIndex);
    const head = runText("git", ["rev-parse", "--verify", "-q", "HEAD"], root).stdout.trim();
    const headTree = head ? gitText(root, ["rev-parse", "HEAD^{tree}"]) : "";
    const branch = runText("git", ["symbolic-ref", "-q", "HEAD"], root).stdout.trim();
    const validated = state?.version === 2 ? [state.lastTree, state.staged || "", state.headTree] : [];
    for (const oid of [tree, staged, headTree]) {
      if (!oid || validated.includes(oid)) continue;
      assertNoSubmodules(root, oid);
      validated.push(oid);
    }
    return { tree, staged, conflicts, conflictObjects, head, headTree, branch };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Walk trees, not history. Include the real commit object separately so
// even a large or shallow repo starts with a small, exact HEAD.
function writePackFile(root: string, trees: string[], objects: string[], state: SbxState, path: string): void {
  const revisions = trees.filter((oid, i) => oid && trees.indexOf(oid) === i);
  const exclude = [state.lastTree, state.staged || "", state.staged ? state.headTree : ""];
  for (const oid of exclude) {
    if (oid && !revisions.includes("^" + oid) && runText("git", ["cat-file", "-e", oid], root).status === 0) {
      revisions.push("^" + oid);
    }
  }
  const ids = gitText(root, ["rev-list", "--objects", "--no-object-names", ...revisions]);
  const list = [ids, ...objects].filter(Boolean).join("\n");
  writeFileSync(path + ".objs", list ? list + "\n" : "", "utf8");
  const res = runText("sh", [
    "-c", 'git pack-objects --stdout --quiet < "$1.objs" > "$1"', "--", path,
  ], root);
  if (res.status !== 0) throw new Error("sbx-wt: git pack-objects failed: " + res.stderr.trim());
}

function sanitizeSlug(input: string): string {
  const cleaned = input.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "wt";
}

function defaultSandboxName(repoRoot: string): string {
  const repoSlug = sanitizeSlug(basename(repoRoot)).slice(0, 20);
  const hash = createHash("sha256").update(repoRoot).digest("hex").slice(0, 8);
  let name = ("wt-" + repoSlug + "-" + hash).replace(/-+/g, "-").replace(/-$/, "");
  if (name.length > 48) name = name.slice(0, 48).replace(/-$/, "");
  return name;
}

function listSandboxes(): SandboxEntry[] {
  const res = runSbxText(["ls", "--json"]);
  if (res.status !== 0) {
    throw new Error("sbx-wt: sbx --cloud ls --json failed: " + (res.stderr || res.stdout).trim());
  }
  const trimmed = res.stdout.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed) as SandboxEntry[];
  return Array.isArray(parsed) ? parsed : [];
}

const remoteSnapshot = [
  "snapshot() (",
  '  tmp=$(mktemp -d)',
  '  trap \'rm -rf "$tmp"\' EXIT',
  '  if [ -f .git/index ]; then cp .git/index "$tmp/index"; fi',
  '  export GIT_INDEX_FILE="$tmp/index"',
  "  git add -A",
  "  git write-tree",
  // When returning recipe edits, send the full tree ID for divergence
  // checks but keep declared binaries out of the stdout pack.
  '  if [ "$#" -gt 1 ]; then',
  '    base=$1; shift',
  '    git --literal-pathspecs reset -q "$base" -- "$@"',
  '    git write-tree',
  '  fi',
  ")",
].join("\n");

// Preserve parent links for commits made during the session. Only the
// first commit on a previously unseen history needs a shallow boundary.
const setHead = [
  'if [ -n "$branch" ]; then git symbolic-ref HEAD "$branch"; fi',
  'if [ -n "$head" ]; then',
  '  for p in $(git cat-file commit "$head" | sed -n \'/^$/q; s/^parent //p\'); do',
  '    if ! git cat-file -e "$p" 2>/dev/null; then',
  '      grep -qsx "$head" .git/shallow || echo "$head" >> .git/shallow',
  '      break',
  '    fi',
  '  done',
  '  if [ -n "$branch" ]; then git update-ref HEAD "$head"; else git update-ref --no-deref HEAD "$head"; fi',
  'else git update-ref -d HEAD; fi',
].join("\n");

function pushWorktree(ctx: RepoContext, state: SbxState, force: boolean, snap: Snapshot, quiet = false): number {
  const unchanged = state.lastTree === snap.tree && state.staged === snap.staged &&
    state.head === snap.head && state.branch === snap.branch && (state.conflicts || "") === snap.conflicts;
  const tmp = mkdtempSync(join(tmpdir(), "sbx-wt-pack-"));
  const path = join(tmp, "snapshot.pack");
  try {
    const upload = force || !unchanged;
    if (upload) {
      writePackFile(ctx.repoRoot, [snap.tree, snap.staged, snap.headTree],
        [snap.head, snap.conflicts || "", ...snap.conflictObjects], state, path);
    }
    const script = [
      "set -eu",
      'dir=$1 tree=$2 staged=$3 head=$4 branch=$5 expected=$6 oldhead=$7 oldindex=$8 force=$9',
      'shift 9; upload=$1 conflicts=$2 oldconflicts=$3',
      'mkdir -p "$dir"; cd "$dir"',
      remoteSnapshot,
      'if [ -d .git ]; then',
      '  actual=$(snapshot)',
      '  if [ "$force" = 0 ]; then',
      '    if [ -n "$oldconflicts" ]; then',
      '      actualindex=$(git ls-files -s -z | git hash-object --stdin); oldindex=$oldconflicts',
      '    else actualindex=$(git write-tree); fi',
      '    if { [ "$actual" != "$tree" ] && [ "$actual" != "$expected" ]; } ||',
      '       { [ -n "$oldindex" ] && { [ "$actualindex" != "$oldindex" ] || [ "$(git rev-parse --verify -q HEAD || :)" != "$oldhead" ]; }; }; then',
      '      echo "sbx-wt: remote workspace has unpulled changes; run sbx-wt pull <path...> to overwrite local files, or sbx-wt push --force to discard remote edits." >&2',
      '      exit 1',
      '    fi',
      '  fi',
      'else',
      '  git init -q',
      '  git config user.name sbx-wt',
      '  git config user.email sbx-wt@local',
      '  actual=',
      'fi',
      'if [ "$upload" = 0 ]; then',
      '  if [ -z "$actual" ]; then echo "sbx-wt: missing workspace; run up again" >&2; exit 1; fi',
      '  exit 0',
      'fi',
      "git index-pack --stdin >/dev/null",
      setHead,
      // Include previously untracked source files in the old index so
      // read-tree removes deleted files without cleaning ignored caches.
      'if [ -n "$actual" ]; then git read-tree "$actual"; fi',
      'git read-tree --reset -u "$tree"',
      'if [ -n "$conflicts" ]; then',
      '  git read-tree --empty',
      '  git cat-file blob "$conflicts" | git update-index -z --index-info',
      'else git read-tree -m "$staged"; fi',
    ].join("\n");
    const args = ["--cloud", "--no-input", "exec", "-i", state.name, "sh", "-lc", script, "--",
      state.remoteDir, snap.tree, snap.staged, snap.head, snap.branch, state.lastTree,
      state.head || "", state.staged || "", force ? "1" : "0", upload ? "1" : "0",
      snap.conflicts || "", state.conflicts || ""];
    const res = runText("sh", ["-c", 'file=$1; shift; exec "$@" < "$file"', "--",
      upload ? path : "/dev/null", sbxBin(), ...args]);
    checkAuthCooldown(res.stderr + res.stdout);
    if (res.status !== 0) throw new Error("sbx-wt: sync failed: " + (res.stderr || res.stdout).trim());
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  state.version = 2;
  state.lastTree = snap.tree;
  state.headTree = snap.headTree;
  state.staged = snap.staged;
  state.conflicts = snap.conflicts;
  state.head = snap.head;
  state.branch = snap.branch;
  saveState(ctx, state);
  if (!quiet) console.log("sbx-wt: " + (unchanged ? "up to date" : "synced") + " (" + snap.tree.slice(0, 12) + ")");
  return 0;
}

function stopSandbox(target: string): void {
  withFileLock(controlLockPath(), () => {
    const res = runSbxText(["stop", target]);
    if (res.status !== 0) {
      throw new Error("sbx-wt: failed to stop " + target + ": " + (res.stderr || res.stdout).trim());
    }
  });
}

function cmdUp(ctx: RepoContext, args: string[], quiet = false): number {
  let keep = false;
  let size = "medium";
  let ttl = DEFAULT_TTL;
  let explicitName = "";
  let image = DEFAULT_IMAGE;
  let noPrep = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--keep") keep = true;
    else if (arg === "--large") size = "large";
    else if (arg === "--no-prep") noPrep = true;
    else if (arg === "--ttl" && i + 1 < args.length) ttl = args[++i];
    else if (arg === "--name" && i + 1 < args.length) explicitName = args[++i];
    else if (arg === "--image" && i + 1 < args.length) image = args[++i];
    else {
      console.error("sbx-wt up: unknown or incomplete option: " + arg);
      return 2;
    }
  }

  // Validate repo/submodules before touching cloud control plane.
  const snap = snapshotWorktree(ctx.repoRoot);

  const existing = loadState(ctx);
  const name = explicitName || existing?.name || defaultSandboxName(ctx.repoRoot);
  const remoteDir = existing?.remoteDir || remoteDirDefault();
  let createdNew = false;
  let replaced = "";

  withFileLock(controlLockPath(), () => {
    clearPendingDeleteLocked(name);
    const boxes = listSandboxes();
    if (existing && existing.name !== name) {
      const old = boxes.find((b) => b.name === existing.name);
      if (old && old.status !== "stopped") replaced = old.id || old.name;
    }
    const found = boxes.find((b) => b.name === name);
    if (found) {
      if (found.status === "stopped") {
        const wake = runSbxText(["exec", name, "true"]);
        if (wake.status !== 0) {
          throw new Error("sbx-wt: failed to wake stopped sandbox " + name + ": " + (wake.stderr || wake.stdout).trim());
        }
      }
      return;
    }

    const onTimeout = keep ? "stop" : "delete";
    const createRes = runSbxText([
      "create",
      "--name",
      name,
      "--type",
      size,
      "--ttl",
      ttl,
      "--on-timeout",
      onTimeout,
      "--no-progress",
      image,
    ]);
    if (createRes.status !== 0) {
      throw new Error("sbx-wt: failed to create sandbox " + name + ": " + (createRes.stderr || createRes.stdout).trim());
    }
    createdNew = true;
  });

  const previous = !createdNew && existing?.name === name ? existing : undefined;
  const state = currentState({
    version: 2,
    name,
    image,
    size,
    ttl,
    keep,
    remoteDir,
    lastTree: previous?.lastTree || "",
    headTree: previous?.headTree || "",
    createdAt: previous?.createdAt || new Date().toISOString(),
    staged: previous?.staged,
    conflicts: previous?.conflicts,
    head: previous?.head,
    branch: previous?.branch,
  });

  try {
    if (!noPrep) {
      const prepScript = "if command -v mekugi-sync-harness-tools >/dev/null 2>&1; then mekugi-sync-harness-tools; fi";
      const prepRes = runSbxText(["exec", name, "sh", "-lc", prepScript]);
      if (prepRes.stderr.trim()) process.stderr.write(prepRes.stderr);
      if (prepRes.stdout.trim()) process.stderr.write(prepRes.stdout);
      if (prepRes.status !== 0) {
        throw new Error("sbx-wt: harness prep failed in " + name);
      }
    }
    pushWorktree(ctx, state, false, snap, quiet);
  } catch (err) {
    if (createdNew && !keep) {
      try {
        withFileLock(controlLockPath(), () => {
          runSbxText(["rm", "--force", name]);
        });
      } catch {
        // Best-effort cleanup of newly created ephemeral sandbox.
      }
    }
    throw err;
  }

  // The new binding is committed. Never roll it back on a cleanup failure.
  if (replaced) {
    try {
      stopSandbox(replaced);
    } catch (err) {
      console.error("sbx-wt: warning: previous sandbox may still be running: " + String(err));
    }
  }
  return 0;
}

function bound(ctx: RepoContext): SbxState {
  const state = loadState(ctx);
  if (!state) throw new Error("sbx-wt: no sandbox bound for this worktree; run 'sbx-wt up' first.");
  if (state.deleteToken) cancelPendingDelete(state.name, ctx, state);
  return state;
}

function cmdPush(ctx: RepoContext, args: string[]): number {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--force")) {
    console.error("usage: sbx-wt push [--force]");
    return 2;
  }
  const state = bound(ctx);
  return pushWorktree(ctx, state, args.length === 1, snapshotWorktree(ctx.repoRoot, state));
}

function hooksDirectory(root: string): string {
  return process.env.SBX_WT_HOOKS || gitText(root, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]);
}

// Do not let a remote edit grant itself host execution or signing rights.
function checkReturnedPaths(root: string, before: string, after: string): void {
  const protectedPaths = [".sbx-wt.json"];
  const hooks = hooksDirectory(root);
  for (const dir of [hooks, existsSync(hooks) ? realpathSync(hooks) : hooks]) {
    if (dir === root) throw new Error("sbx-wt: repository root is the active Git hooks directory");
    if (dir.startsWith(root + "/")) protectedPaths.push(dir.slice(root.length + 1));
  }
  const check = runText("git", ["--literal-pathspecs", "diff", "--quiet", "--no-ext-diff",
    before, after, "--", ...protectedPaths], root);
  if (check.status !== 0) throw new Error("sbx-wt: refusing sandbox changes to Git hooks or .sbx-wt.json");
}

// Send only new Git objects. Never stage generated output in the user's index.
function receiveEdits(ctx: RepoContext, state: SbxState, recipe?: Recipe, failed = false): void {
  const script = [
    "set -eu",
    remoteSnapshot,
    'trees=$(snapshot "$@")',
    'base=$1; set -- $trees',
    'source=${2:-$1}',
    'printf "%s %s\\n" "$1" "$source"',
    'if [ "$source" != "$base" ]; then',
    '  git rev-list --objects --no-object-names "$source" "^$base" | git pack-objects --stdout --quiet',
    'fi',
  ].join("\n");
  const receive = [
    "set -eo pipefail",
    'base=$1; shift',
    '"$@" | {',
    '  read -r tree source',
    '  [[ "$tree" =~ ^[a-f0-9]{40}$ && "$source" =~ ^[a-f0-9]{40}$ ]]',
    '  if [ "$base" != "$source" ]; then git index-pack --stdin >/dev/null; fi',
    '  echo "$tree $source"',
    '}',
  ].join("\n");
  const res = runText("bash", ["-c", receive, "--", state.lastTree, sbxBin(), "--cloud", "--no-input",
    "exec", "-w", state.remoteDir, state.name, "sh", "-lc", script, "--", state.lastTree,
    ...(recipe?.artifacts || [])], ctx.repoRoot);
  if (res.status !== 0) throw new Error("sbx-wt: failed to receive sandbox edits: " + res.stderr.trim());
  const [tree, source] = res.stdout.trim().split(" ");
  if (tree === state.lastTree) return;
  if (source !== state.lastTree && recipe?.local) {
    // Never run a local target from build definitions just returned by SBX.
    if (!failed) throw new Error("sbx-wt: sandbox changed source files; refusing to run local target");
  } else if (source !== state.lastTree) {
    assertNoSubmodules(ctx.repoRoot, source);
    checkReturnedPaths(ctx.repoRoot, state.lastTree, source);
    const tmp = mkdtempSync(join(tmpdir(), "sbx-wt-return-"));
    try {
      // A two-tree merge protects concurrent edits, including deletions,
      // only when the temporary index reflects the current local files.
      const tempIndex = join(tmp, "index");
      seedIndex(ctx.repoRoot, tempIndex);
      gitText(ctx.repoRoot, ["add", "-A"], tempIndex);
      const apply = runText("git", ["read-tree", "-m", "-u", state.lastTree, source], ctx.repoRoot, tempIndex);
      if (apply.status !== 0) {
        throw new Error("sbx-wt: sandbox edits conflict with local changes; both preserved.\n" + apply.stderr.trim());
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  state.lastTree = tree;
  saveState(ctx, state);
}

function runLive(cmd: string, args: string[], cwd: string): number {
  const res = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (res.error) throw new Error("sbx-wt: failed to run " + cmd + ": " + res.error.message);
  return res.status ?? 1;
}

// Reviews need local history and credentials. Reconcile both sides before
// launching, then release the workspace lock for the duration of the review.
function syncReview(ctx: RepoContext): number {
  if (!loadState(ctx)) return 0;
  const state = bound(ctx);
  receiveEdits(ctx, state);
  return pushWorktree(ctx, state, false, snapshotWorktree(ctx.repoRoot, state), true);
}

function invokesKanteiInShell(script: string): boolean {
  let quote: "'" | '"' | "" = "";
  let escaped = false;
  let atCmdStart = true;
  let token = "";
  let tokenQuoted = false;
  let tokenAssign = false;
  const checkToken = (): boolean => {
    if (!token) return false;
    const current = token;
    const quoted = tokenQuoted;
    const assign = tokenAssign;
    token = "";
    tokenQuoted = false;
    tokenAssign = false;
    if (!atCmdStart) return false;
    if (assign || (!quoted && (current === "command" || current === "env"))) {
      return false;
    }
    const base = current.split("/").pop() || current;
    if (base === "kantei") return true;
    atCmdStart = false;
    return false;
  };
  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (escaped) {
      token += ch;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = "";
      else token += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") escaped = true;
      else if (ch === '"') quote = "";
      else token += ch;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      tokenQuoted = true;
      continue;
    }
    if (ch === "#" && !token) {
      while (i < script.length && script[i] !== "\n") i++;
      atCmdStart = true;
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|" || ch === "\n" || ch === "(" || ch === ")") {
      if (checkToken()) return true;
      atCmdStart = true;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      if (checkToken()) return true;
      continue;
    }
    if (ch === "=" && !tokenQuoted && /^[A-Za-z_][A-Za-z0-9_]*$/.test(token)) {
      tokenAssign = true;
    }
    token += ch;
  }
  return checkToken();
}

function cmdExec(ctx: RepoContext, args: string[], recipe?: Recipe, synced = false): number {
  const cmd = args[0] === "--" ? args.slice(1) : args;
  if (!cmd.length) {
    console.error("sbx-wt exec: missing command (usage: sbx-wt exec <cmd...>)");
    return 2;
  }
  if (!recipe && cmd.length === 1 && invokesKanteiInShell(cmd[0])) {
    console.error('sbx-wt exec: kantei needs host credentials and git history; run "sbx-wt kantei <args...>" on the host');
    return 2;
  }
  const state = bound(ctx);
  const outputs = recipe?.artifacts || [];
  const before = outputs.map(path => artifactStamp(ctx, path));
  if (!synced) pushWorktree(ctx, state, false, snapshotWorktree(ctx.repoRoot, state), true);
  const script = [". /etc/sandbox-persistent.sh 2>/dev/null || true"];
  if (recipe?.native) {
    const platform = runText("uname", ["-sm"]).stdout.trim();
    script.push('if [ "$(uname -sm)" != "$1" ]; then echo "sbx-wt: native recipe requires sandbox and host OS/architecture to match" >&2; exit 1; fi; shift');
    cmd.unshift(platform);
  }
  if (recipe?.runner === "shadowtree") {
    script.push(
      'export PATH="$HOME/.local/bin:$PATH"',
      "if ! command -v shadowtree >/dev/null; then",
      '  GOBIN="$HOME/.local/bin" go install github.com/yusing/shadowtree/cmd/shadowtree@v0.0.0-20261219173900-3f30f985afc3 || exit $?',
      "fi",
    );
  }
  const shell = !recipe && cmd.length === 1;
  script.push(shell ? cmd[0] : 'exec "$@"');
  const code = runLive(sbxBin(), ["--cloud", "--no-input", "exec", "-w", state.remoteDir, state.name,
    "bash", "-lc", script.join("\n"), "--", ...(shell ? [] : cmd)], ctx.repoRoot);
  if (code === 125) return code;
  receiveEdits(ctx, state, recipe, code !== 0);
  if (code !== 0 || !recipe) return code;
  if (outputs.length) receiveArtifacts(ctx, state, outputs, before);
  if (recipe.local) return runLive(recipe.runner, [recipe.local], ctx.repoRoot);
  return 0;
}

interface Recipe {
  runner: string;
  target?: string;
  artifacts?: string[];
  native?: boolean;
  local?: string;
}

function projectConfig(root: string): { recipes?: Record<string, Recipe>; hookOutputs?: string[] } {
  const file = join(root, ".sbx-wt.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

function cmdRecipe(ctx: RepoContext, name: string, args: string[]): number {
  const recipes = projectConfig(ctx.repoRoot).recipes ?? {};
  if (!recipes || typeof recipes !== "object" || Array.isArray(recipes)) {
    throw new Error("sbx-wt: expected a recipes object in .sbx-wt.json");
  }
  if (name === "recipes") {
    for (const key of Object.keys(recipes)) {
      const r = recipes[key];
      console.log(key + ": " + r.runner + " " + (r.target || key));
    }
    return 0;
  }
  const recipe = recipes[name];
  if (!Object.keys(recipes).includes(name)) {
    throw new Error("sbx-wt: unknown command: " + name + "; see sbx-wt --help or sbx-wt recipes");
  }
  if (!recipe || !["make", "just", "shadowtree"].includes(recipe.runner) ||
      (recipe.target !== undefined && typeof recipe.target !== "string") ||
      (recipe.local !== undefined && typeof recipe.local !== "string") ||
      !/^[\w][\w.:-]*$/.test(recipe.target ?? name) ||
      (recipe.local !== undefined && !/^[\w][\w.:-]*$/.test(recipe.local)) ||
      (recipe.native !== undefined && typeof recipe.native !== "boolean") ||
      (recipe.artifacts !== undefined && !Array.isArray(recipe.artifacts))) {
    throw new Error("sbx-wt: invalid recipe " + name + " in .sbx-wt.json");
  }
  const paths = recipe.artifacts || [];
  for (let i = 0; i < paths.length; i++) {
    validateRelativePath(paths[i]);
    if (paths.indexOf(paths[i]) !== i) throw new Error("sbx-wt: duplicate artifact: " + paths[i]);
  }
  const existing = loadState(ctx);
  if (!existing) cmdUp(ctx, recipe.native ? ["--large"] : [], true);
  // A failed command can release its lease. A failed return must leave
  // the sandbox bound so the user can recover conflicting files.
  const code = cmdExec(ctx, [recipe.runner, recipe.target || name, ...args], recipe, !existing);
  if (!existing || existing.deleteToken) {
    try {
      cmdDown(ctx, [], true);
    } catch (err) {
      console.error("sbx-wt: automatic cleanup failed: " + String(err));
    }
  }
  return code;
}

function validateRelativePath(p: string): void {
  if (typeof p !== "string" || !p || isAbsolute(p)) {
    throw new Error("sbx-wt pull: path must be relative to repo root: " + p);
  }
  const parts = p.split("/");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].toLowerCase() === ".git" || parts[i] === "." || !parts[i]) throw new Error("sbx-wt: invalid path: " + p);
    if (parts[i] === "..") {
      throw new Error("sbx-wt pull: parent traversal not allowed: " + p);
    }
  }
}

function download(state: SbxState, paths: string[], destination: string): void {
  const res = runText("bash", [
    "-c",
    'set -o pipefail; sbx="$1"; name="$2"; rdir="$3"; shift 3; "$sbx" --cloud --no-input exec "$name" tar -cf - -C "$rdir" -- "$@" | tar -xf -',
    "--", sbxBin(), state.name, state.remoteDir, ...paths,
  ], destination);
  checkAuthCooldown(res.stderr + res.stdout);
  if (res.status !== 0) throw new Error("sbx-wt: download failed: " + (res.stderr || res.stdout).trim());
}

function artifactStamp(ctx: RepoContext, path: string): string {
  const dst = join(ctx.repoRoot, path);
  let parent = dirname(dst);
  while (!existsSync(parent)) parent = dirname(parent);
  if (realpathSync(parent) !== parent || !lstatSync(parent).isDirectory()) {
    throw new Error("sbx-wt: unsafe artifact destination: " + path);
  }
  if (!existsSync(dst)) return "";
  const stat = lstatSync(dst);
  if (!stat.isFile()) throw new Error("sbx-wt: unsafe artifact destination: " + path);
  return [stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join(":");
}

function receiveArtifacts(ctx: RepoContext, state: SbxState, paths: string[], before: string[]): void {
  // Stage the complete set before replacing any local output.
  const tmp = mkdtempSync(join(ctx.repoRoot, ".sbx-wt-artifacts-"));
  try {
    // Exec stdout is a bounded replay buffer. Stream large binaries
    // through the cloud file API instead, restoring modes it drops.
    const inspect = [
      "set -eu",
      'for p do',
      '  if [ ! -f "$p" ] || [ "$(realpath -- "$p")" != "$PWD/$p" ]; then',
      '    echo "sbx-wt: missing or unsafe artifact: $p" >&2; exit 1',
      '  fi',
      '  stat -c %a -- "$p"',
      '  git hash-object --no-filters -- "$p"',
      'done',
    ].join("\n");
    const info = runSbxText(["exec", "-w", state.remoteDir, state.name, "sh", "-c", inspect, "--", ...paths]);
    if (info.status !== 0) throw new Error(info.stderr.trim());
    const metadata = info.stdout.trim().split("\n");
    for (let i = 0; i < paths.length; i++) {
      const src = join(tmp, paths[i]);
      const remote = state.name + ":" + join(state.remoteDir, paths[i]);
      mkdirSync(dirname(src), { recursive: true });
      const transfer = runSbxText(["cp", remote, src]);
      if (transfer.status !== 0) throw new Error("sbx-wt: download " + paths[i] + ": " + transfer.stderr.trim());
      const mode = metadata[i * 2];
      const oid = gitText(ctx.repoRoot, ["hash-object", "--no-filters", "--", src]);
      if (!/^[0-7]{3}$/.test(mode) || oid !== metadata[i * 2 + 1]) {
        throw new Error("sbx-wt: artifact metadata or contents differ: " + paths[i]);
      }
      chmodSync(src, parseInt(mode, 8));
    }
    for (let i = 0; i < paths.length; i++) {
      if (artifactStamp(ctx, paths[i]) !== before[i]) {
        throw new Error("sbx-wt: artifact changed locally during build: " + paths[i]);
      }
    }
    for (const path of paths) {
      const dst = join(ctx.repoRoot, path);
      mkdirSync(dirname(dst), { recursive: true });
      renameSync(join(tmp, path), dst);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function cmdPull(ctx: RepoContext, args: string[]): number {
  const paths = args[0] === "--" ? args.slice(1) : args;
  if (!paths.length) throw new Error("sbx-wt pull: missing path(s)");
  for (const path of paths) validateRelativePath(path);
  const state = bound(ctx);
  download(state, paths, ctx.repoRoot);
  console.log("sbx-wt: pulled " + String(paths.length) + " path(s) from " + state.name);
  return 0;
}

// Let native Git choose the exact commit index (-a, --only, amend),
// launch the editor and sign once. Its hook calls cross the boundary;
// the resulting commit, not a second independently signed commit, is
// installed on the sandbox branch.
function cmdHook(ctx: RepoContext, hook: string, args: string[], standalone: boolean): number {
  const state = bound(ctx);
  const root = ctx.repoRoot;
  const staged = gitText(root, ["write-tree"]);
  assertNoSubmodules(root, staged);
  const head = runText("git", ["rev-parse", "--verify", "-q", "HEAD"], root).stdout.trim();
  const branch = runText("git", ["symbolic-ref", "-q", "HEAD"], root).stdout.trim();
  const base = head ? gitText(root, ["rev-parse", "HEAD^{tree}"]) : "";
  const tmp = mkdtempSync(join(tmpdir(), "sbx-wt-hook-"));
  try {
    const pack = join(tmp, "hook.pack");
    const output = join(tmp, "output");
    const message = hook === "prepare-commit-msg" || hook === "commit-msg";
    const msg = message ? gitText(root, ["hash-object", "-w", "--", args[0]]) : "";
    const source = process.env.SBX_WT_HOOKS;
    const blob = !standalone && source ? gitText(root, ["hash-object", "-w", "--", join(source, hook)]) : "";
    // Keep repo hooks beside their staged helper scripts. Linked worktrees
    // may point at the primary checkout's absolute hooks directory.
    let hookDir = ".git/hooks";
    if (source) {
      const common = gitText(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
      for (const checkout of [root, dirname(common)]) {
        if (source.startsWith(checkout + "/")) {
          hookDir = source.slice(checkout.length + 1);
          break;
        }
      }
    }
    writePackFile(root, [staged, base], [head, blob, msg], state, pack);

    const script = [
      "set -eu",
      "unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES",
      'base=$1 staged=$2 head=$3 branch=$4 hook=$5 blob=$6 msg=$7',
      'export MEKUGI_SBX_REMOTE=1 MEKUGI_PRECOMMIT_AUTO_UPDATE=$8 MEKUGI_ALLOW_MIXED_GENERATED=$9',
      'shift 9; pathspec=$1 hookdir=$2; shift 2',
      "tmp=$(mktemp -d)",
      'trap \'rm -rf "$tmp"\' EXIT',
      'cd "$tmp"',
      "git init -q",
      'printf "%s\\n" "$base/.git/objects" > .git/objects/info/alternates',
      "git index-pack --stdin >/dev/null",
      setHead,
      'if [ "$pathspec" = 1 ]; then export GIT_INDEX_FILE="$tmp/.git/next-index"; fi',
      'git read-tree --reset -u "$staged"',
      'for dir in node_modules apps/web/node_modules mekugi-webui/app/node_modules; do',
      '  if [ -d "$base/$dir" ] && [ -d "$(dirname "$dir")" ] && [ ! -e "$dir" ]; then ln -s "$base/$dir" "$dir"; fi',
      "done",
      "if [ -r /etc/sandbox-persistent.sh ]; then . /etc/sandbox-persistent.sh; fi",
      'path=./.githooks/$hook',
      'if [ -n "$blob" ]; then',
      '  if [ ! -d "$hookdir" ]; then hookdir=.git/hooks; fi',
      '  path=./$hookdir/$hook',
      '  rm -f -- "$path"',
      '  git cat-file blob "$blob" > "$path"; chmod +x "$path"',
      "fi",
      'if [ -n "$msg" ]; then',
      '  git cat-file blob "$msg" > .git/COMMIT_EDITMSG',
      '  set -- .git/COMMIT_EDITMSG "$@"',
      'fi',
      '"$path" "$@" >&2',
      'if [ -n "$msg" ]; then cat .git/COMMIT_EDITMSG; fi',
      'if [ "$hook" = pre-commit ]; then',
      '  after=$(git write-tree)',
      '  if [ "$after" != "$staged" ]; then',
      '    git diff --binary --no-ext-diff --no-textconv "$staged" "$after"',
      "    exit " + String(PRECOMMIT_CHANGED_EXIT),
      "  fi",
      "fi",
    ].join("\n");
    const pathspec = (process.env.GIT_INDEX_FILE || "").includes("next-index");
    const auto = process.env.MEKUGI_PRECOMMIT_AUTO_UPDATE || "1";
    const res = spawnSync("sh", [
      "-c", 'in=$1 out=$2; shift 2; exec "$@" < "$in" > "$out"', "--", pack, output,
      sbxBin(), "--cloud", "--no-input", "exec", "-i", state.name, "sh", "-lc", script,
      "--", state.remoteDir, staged, head, branch, hook, blob, msg, auto,
      process.env.MEKUGI_ALLOW_MIXED_GENERATED || "0", pathspec ? "1" : "0", hookDir, ...(message ? args.slice(1) : args),
    ], { stdio: ["ignore", "ignore", "inherit"] });
    if (res.error) throw new Error("sbx-wt: " + res.error.message);
    const code = res.status ?? 1;
    if (code === 0 && message) copyFileSync(output, resolve(root, args[0]));
    if (code !== PRECOMMIT_CHANGED_EXIT || hook !== "pre-commit") return code;
    if (pathspec) throw new Error("sbx-wt: cannot restage hook edits during a pathspec commit");
    if (gitText(root, ["write-tree"]) !== staged ||
        runText("git", ["rev-parse", "--verify", "-q", "HEAD"], root).stdout.trim() !== head) {
      throw new Error("sbx-wt: local HEAD or index changed while remote hook ran");
    }
    // Check the actual result in a disposable index before touching the
    // worktree. A remote hook cannot silently expand the signing scope.
    const preview = join(tmp, "index");
    gitText(root, ["read-tree", staged], preview);
    gitText(root, ["apply", "--cached", output], preview);
    const updated = gitText(root, ["write-tree"], preview);
    checkReturnedPaths(root, staged, updated);
    assertNoSubmodules(root, updated);
    const allowed = projectConfig(root).hookOutputs || [];
    if (!Array.isArray(allowed)) throw new Error("sbx-wt: expected an array of hookOutputs");
    for (const path of allowed) validateRelativePath(path);
    const diff = ["diff", "--name-only", "--no-renames", "--no-ext-diff"];
    const initial = gitText(root, [...diff, "--cached"]).split("\n");
    const changes = gitText(root, [...diff, staged, updated]).split("\n");
    const extra = changes.filter(path => !initial.includes(path) &&
      !allowed.some(dir => path === dir || path.startsWith(dir + "/")));
    gitText(root, ["apply", "--index", output]);
    if (extra.length && !standalone) {
      console.error("sbx-wt: pre-commit staged additional paths; review and retry: " + extra.join(", "));
      return 1;
    }
    console.error("sbx-wt: remote pre-commit updated staged files locally" + (standalone ? "; review and retry commit." : "."));
    return standalone ? 1 : 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Let Git expand aliases and run sequencers normally. Only commit hooks
// move to SBX; e.g. reference-transaction still guards local ref updates.
function gitWithHooks(ctx: RepoContext, args: string[]): number {
  const hooks = hooksDirectory(ctx.repoRoot);
  if (!existsSync(hooks) || !statSync(hooks).isDirectory()) return runLive("git", args, process.cwd());
  const dir = mkdtempSync(join(tmpdir(), "sbx-wt-hooks-"));
  try {
    for (const hook of readdirSync(hooks)) {
      const path = join(hooks, hook);
      const proxy = join(dir, hook);
      if (!["pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-commit"].includes(hook)) {
        symlinkSync(path, proxy);
        continue;
      }
      if (!existsSync(path) || !(statSync(path).mode & 0o111)) continue;
      writeFileSync(proxy, '#!/bin/sh\nexec "$SBX_WT_EXE" __hook ' + hook + ' "$@"\n');
      chmodSync(proxy, 0o755);
    }
    return runLive("env", ["SBX_WT_EXE=" + process.execPath, "SBX_WT_HOOKS=" + hooks,
      "git", "-c", "core.hooksPath=" + dir, ...args], process.cwd());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function cmdGit(ctx: RepoContext, args: string[]): number {
  const sub = args[0];
  if (!sub || sub.startsWith("-")) throw new Error("usage: sbx-wt git <command> [args...]");
  const state = bound(ctx);
  const snap = snapshotWorktree(ctx.repoRoot, state);
  pushWorktree(ctx, state, false, snap, true);
  // Replay path operations against the same working tree, from the same
  // subdirectory. Never duplicate prompts, network writes or signing.
  const interactive = args.some(a => /^(-[pi]|--patch|--interactive|--pathspec-from-file)/.test(a));
  // Ignored inputs to add -f and responses to add -p only exist locally.
  const localAdd = sub === "add" && args.some(a => a === "--force" || /^-[^-]*f/.test(a));
  const readOnly = ["status", "diff", "ls-files", "show", "log", "rev-parse"].includes(sub);
  // A restore can reference arbitrary local history outside the shallow
  // boundary. Transfer Git's result rather than resolving that ref twice.
  const replay = !snap.conflicts && !interactive && !localAdd && ["add", "rm", "mv"].includes(sub);
  let remoteIndex = "";
  if (replay) {
    const prefix = gitText(process.cwd(), ["rev-parse", "--show-prefix"]);
    const remote = runSbxText(["exec", "-w", join(state.remoteDir, prefix), state.name,
      "sh", "-c", 'git "$@" >/dev/null && git write-tree', "--", ...args]);
    if (remote.status !== 0) {
      process.stderr.write(remote.stderr);
      return remote.status;
    }
    remoteIndex = remote.stdout.trim();
  }
  const code = gitWithHooks(ctx, args);
  if (readOnly) return code;
  const after = snapshotWorktree(ctx.repoRoot, state);
  if (sub === "add" && !after.conflicts && remoteIndex === after.staged && after.tree === snap.tree &&
      after.head === snap.head && after.branch === snap.branch) {
    state.staged = after.staged;
    saveState(ctx, state);
  } else if (replay || after.conflicts !== snap.conflicts || after.tree !== snap.tree || after.staged !== snap.staged ||
      after.head !== snap.head || after.branch !== snap.branch) {
    // Account for our own remote index update, not unrelated remote
    // worktree edits. Only an explicit push --force may discard those.
    if (replay) state.staged = remoteIndex;
    pushWorktree(ctx, state, false, after, true);
  }
  return code;
}

function cmdStatus(ctx: RepoContext): number {
  const state = loadState(ctx);
  if (!state) {
    console.log("sbx-wt: no sandbox bound for " + ctx.repoRoot);
    return 0;
  }
  console.log(JSON.stringify(state, null, 2));
  return 0;
}

function cmdDown(ctx: RepoContext, args: string[], quiet = false): number {
  let now = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--now") now = true;
    else {
      console.error("sbx-wt down: unknown option: " + args[i]);
      return 2;
    }
  }
  const state = loadState(ctx);
  if (!state) {
    console.log("sbx-wt: no sandbox bound for this worktree");
    return 0;
  }
  if (state.keep) {
    stopSandbox(state.name);
    console.log("sbx-wt: stopped " + state.name);
    return 0;
  }

  const delay = now ? 0 : deleteDelaySec();
  if (delay <= 0) {
    withFileLock(controlLockPath(), () => {
      clearPendingDeleteLocked(state.name);
      const res = runSbxText(["rm", "--force", state.name]);
      if (res.status !== 0) {
        throw new Error("sbx-wt: failed to remove " + state.name + ": " + (res.stderr || res.stdout).trim());
      }
    });
    if (existsSync(ctx.stateFile)) {
      rmSync(ctx.stateFile, { force: true });
    }
    if (!quiet) console.log("sbx-wt: deleted " + state.name);
    return 0;
  }

  const token = createHash("sha256")
    .update(String(Date.now()) + "-" + String(process.pid) + "-" + String(Math.random()))
    .digest("hex")
    .slice(0, 16);
  const deleteAfter = new Date(Date.now() + delay * 1000).toISOString();
  let pid = 0;

  withFileLock(controlLockPath(), () => {
    clearPendingDeleteLocked(state.name);
    pid = spawnReaper(state.name, token, delay);
    const pendingPath = pendingDeletePath(state.name);
    mkdirSync(dirname(pendingPath), { recursive: true });
    const record: PendingDelete = {
      name: state.name,
      token,
      deleteAfter,
      stateFile: ctx.stateFile,
      pid,
    };
    const tmp = pendingPath + ".tmp." + String(process.pid);
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", "utf8");
    renameSync(tmp, pendingPath);
  });

  state.deleteAfter = deleteAfter;
  state.deleteToken = token;
  state.deletePid = pid;
  saveState(ctx, state);
  if (!quiet) console.log(
    "sbx-wt: scheduled deletion of " +
      state.name +
      " in " +
      formatDelay(delay) +
      " (run 'sbx-wt down --now' to delete immediately)",
  );
  return 0;
}

function cmdReap(args: string[]): number {
  if (args.length !== 2) return 2;
  const name = args[0];
  const token = args[1];
  withFileLock(controlLockPath(), () => {
    const pendingPath = pendingDeletePath(name);
    if (!existsSync(pendingPath)) return;
    let pending: PendingDelete;
    try {
      pending = JSON.parse(readFileSync(pendingPath, "utf8")) as PendingDelete;
    } catch {
      rmSync(pendingPath, { force: true });
      return;
    }
    if (pending.token !== token) return;
    rmSync(pendingPath, { force: true });
    let removed = false;
    try {
      const res = runSbxText(["rm", "--force", name]);
      removed = res.status === 0 || /not found/i.test(res.stderr + "\n" + res.stdout);
    } catch {
      // Best-effort cloud removal; cloud TTL remains the fallback.
    }
    if (removed && pending.stateFile && existsSync(pending.stateFile)) {
      try {
        const s = JSON.parse(readFileSync(pending.stateFile, "utf8")) as StoredState;
        if (s.name === name && s.deleteToken === token) {
          rmSync(pending.stateFile, { force: true });
        }
      } catch {
        // Ignore stale or missing state file.
      }
    }
  });
  return 0;
}

function main(): number {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    console.log(HELP);
    return 0;
  }
  if (args.length === 1 && args[0] === "--version") {
    console.log(VERSION);
    return 0;
  }

  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "__reap") return cmdReap(rest);

  const ctx = resolveRepoContext();

  if (sub === "status") return cmdStatus(ctx);
  // Dispatch explicit argv only. Never evaluate a sandbox shell string locally.
  const cmd = sub === "exec" ? (rest[0] === "--" ? rest.slice(1) : rest) : args;
  if (cmd[0] === "kantei") {
    withFileLock(ctx.lockFile, () => syncReview(ctx));
    return runLive("kantei", cmd.slice(1), process.cwd());
  }
  // Git invokes this subprocess while the parent already owns the lock.
  if (sub === "__hook") return cmdHook(ctx, rest[0], rest.slice(1), false);
  return withFileLock(ctx.lockFile, () => {
    if (sub === "up") return cmdUp(ctx, rest);
    if (sub === "down") return cmdDown(ctx, rest);
    if (sub === "push") return cmdPush(ctx, rest);
    if (sub === "exec") return cmdExec(ctx, rest);
    if (sub === "git") return cmdGit(ctx, rest);
    if (sub === "pre-commit") return cmdHook(ctx, "pre-commit", [], true);
    if (sub === "pull") return cmdPull(ctx, rest);
    return cmdRecipe(ctx, sub, rest);
  });
}

try {
  process.exitCode = main();
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(msg);
  process.exitCode = 1;
}
