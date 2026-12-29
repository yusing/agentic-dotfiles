import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

declare function flock(fd: number, operation: number): number;

const VERSION = "1.1.0";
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
  "sbx-wt " + VERSION + " - Git-native Docker Cloud Sandbox worktree helper",
  "",
  "Usage:",
  "  sbx-wt up [--keep] [--large] [--ttl 4h] [--name <slug>] [--image <ref>] [--no-prep]",
  "  sbx-wt push [--force]",
  "  sbx-wt exec <cmd...>",
  "  sbx-wt pre-commit",
  "  sbx-wt pull <path...>",
  "  sbx-wt status",
  "  sbx-wt down [--now]",
  "  sbx-wt --version | --help",
].join("\n");

interface SbxState {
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
  deleteAfter?: string;
  deleteToken?: string;
  deletePid?: number;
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
  env?: Record<string, string | undefined>,
): CmdResult {
  const res = spawnSync(cmd, args, {
    cwd: cwd ?? process.cwd(),
    env: env ?? process.env,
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
  return JSON.parse(raw) as SbxState;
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

function headTreeOid(repoRoot: string): string {
  const res = runText("git", ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"], repoRoot);
  return res.status === 0 ? res.stdout.trim() : "";
}

function snapshotWorktree(repoRoot: string): { tree: string; headTree: string } {
  const tmp = mkdtempSync(join(tmpdir(), "sbx-wt-idx-"));
  const idx = join(tmp, "index");
  try {
    const env: Record<string, string | undefined> = { ...process.env, GIT_INDEX_FILE: idx };
    const addRes = runText("git", ["add", "-A"], repoRoot, env);
    if (addRes.status !== 0) {
      throw new Error("sbx-wt: git add -A failed: " + addRes.stderr.trim());
    }
    const wtRes = runText("git", ["write-tree"], repoRoot, env);
    if (wtRes.status !== 0 || !wtRes.stdout.trim()) {
      throw new Error("sbx-wt: git write-tree failed: " + wtRes.stderr.trim());
    }
    const tree = wtRes.stdout.trim();
    const headTree = headTreeOid(repoRoot);
    assertNoSubmodules(repoRoot, tree);
    if (headTree) assertNoSubmodules(repoRoot, headTree);
    return { tree, headTree };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function objectExistsLocally(repoRoot: string, oid: string): boolean {
  if (!oid) return false;
  const res = runText("git", ["cat-file", "-e", oid], repoRoot);
  return res.status === 0;
}

function writePackFile(repoRoot: string, includeOids: string[], excludeOids: string[], packPath: string): void {
  const revArgs = ["rev-list", "--objects", ...includeOids];
  const validExcludes: string[] = [];
  for (let i = 0; i < excludeOids.length; i++) {
    if (objectExistsLocally(repoRoot, excludeOids[i])) {
      validExcludes.push(excludeOids[i]);
    }
  }
  if (validExcludes.length > 0) {
    revArgs.push("--not", ...validExcludes);
  }
  const revRes = runText("git", revArgs, repoRoot);
  if (revRes.status !== 0) {
    throw new Error("sbx-wt: git rev-list failed: " + revRes.stderr.trim());
  }
  const objsPath = packPath + ".objs";
  writeFileSync(objsPath, revRes.stdout, "utf8");
  const packRes = runText(
    "sh",
    ["-c", 'git pack-objects --stdout --quiet < "$1" > "$2"', "--", objsPath, packPath],
    repoRoot,
  );
  if (packRes.status !== 0) {
    throw new Error("sbx-wt: git pack-objects failed: " + packRes.stderr.trim());
  }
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

function queryRemoteTree(name: string, remoteDir: string): string {
  const script = [
    "set -eu",
    'dir="$1"',
    'if [ ! -d "$dir/.git" ]; then exit 0; fi',
    'cd "$dir"',
    "tmp=$(mktemp -d)",
    'trap \'rm -rf "$tmp"\' EXIT',
    'GIT_INDEX_FILE="$tmp/index" git add -A',
    'GIT_INDEX_FILE="$tmp/index" git write-tree',
  ].join("\n");
  const res = runSbxText(["exec", name, "sh", "-lc", script, "--", remoteDir]);
  if (res.status !== 0) {
    throw new Error("sbx-wt: failed to inspect remote workspace: " + (res.stderr || res.stdout).trim());
  }
  const out = res.stdout.trim();
  return /^[0-9a-f]{40}$/.test(out) ? out : "";
}

function pushWorktree(ctx: RepoContext, state: SbxState, force: boolean): number {
  const snap = snapshotWorktree(ctx.repoRoot);
  const remoteTree = queryRemoteTree(state.name, state.remoteDir);

  if (remoteTree && remoteTree === snap.tree) {
    state.lastTree = snap.tree;
    state.headTree = snap.headTree;
    saveState(ctx, state);
    console.log("sbx-wt: up to date (" + snap.tree.slice(0, 12) + ")");
    return 0;
  }

  if (remoteTree && state.lastTree && remoteTree !== state.lastTree && !force) {
    console.error(
      "sbx-wt: remote workspace has unpulled changes (expected " +
        state.lastTree.slice(0, 12) +
        ", found " +
        remoteTree.slice(0, 12) +
        "). Pull them or re-run with --force.",
    );
    return 1;
  }

  const excludes: string[] = [];
  if (remoteTree && state.lastTree) {
    excludes.push(state.lastTree);
  }

  const tmp = mkdtempSync(join(tmpdir(), "sbx-wt-pack-"));
  const packPath = join(tmp, "snapshot.pack");
  try {
    writePackFile(ctx.repoRoot, [snap.tree], excludes, packPath);

    const unpackScript = [
      "set -eu",
      'dir="$1"',
      'tree="$2"',
      'mkdir -p "$dir"',
      'cd "$dir"',
      "if [ ! -d .git ]; then",
      "  git init -q",
      "  git config user.name sbx-wt",
      "  git config user.email sbx-wt@local",
      "fi",
      "git index-pack --stdin >/dev/null",
      'cid=$(printf \'sbx-wt snapshot\\n\' | git commit-tree "$tree")',
      'git update-ref HEAD "$cid"',
      'git read-tree --reset -u "$tree"',
      "git clean -fdq",
      "actual=$(git write-tree)",
      'if [ "$actual" != "$tree" ]; then',
      '  echo "sbx-wt: remote tree mismatch: expected $tree got $actual" >&2',
      "  exit 1",
      "fi",
    ].join("\n");

    const res = runText("sh", [
      "-c",
      'exec "$1" --cloud --no-input exec -i "$2" sh -lc "$3" -- "$4" "$5" < "$6"',
      "--",
      sbxBin(),
      state.name,
      unpackScript,
      state.remoteDir,
      snap.tree,
      packPath,
    ]);
    checkAuthCooldown(res.stderr + "\n" + res.stdout);
    if (res.status !== 0) {
      console.error("sbx-wt: remote unpack failed:\n" + (res.stderr || res.stdout).trim());
      return 1;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  state.lastTree = snap.tree;
  state.headTree = snap.headTree;
  saveState(ctx, state);
  console.log("sbx-wt: synced " + snap.tree.slice(0, 12) + " -> " + state.name + ":" + state.remoteDir);
  return 0;
}

function cmdUp(ctx: RepoContext, args: string[]): number {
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
  snapshotWorktree(ctx.repoRoot);

  return withFileLock(ctx.lockFile, () => {
    const existing = loadState(ctx);
    const name = explicitName || existing?.name || defaultSandboxName(ctx.repoRoot);
    const remoteDir = existing?.remoteDir || remoteDirDefault();
    let createdNew = false;

    withFileLock(controlLockPath(), () => {
      clearPendingDeleteLocked(name);
      const boxes = listSandboxes();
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

    const state: SbxState = {
      version: 1,
      name,
      image,
      size,
      ttl,
      keep,
      remoteDir,
      lastTree: existing && existing.name === name ? existing.lastTree : "",
      headTree: existing && existing.name === name ? existing.headTree : "",
      createdAt: existing && existing.name === name ? existing.createdAt : new Date().toISOString(),
    };

    try {
      if (!noPrep) {
        const prepScript = "if command -v mekugi-sync-harness-tools >/dev/null 2>&1; then mekugi-sync-harness-tools; fi";
        const prepRes = runSbxText(["exec", name, "sh", "-lc", prepScript]);
        if (prepRes.stderr.trim()) process.stderr.write(prepRes.stderr);
        if (prepRes.stdout.trim()) process.stdout.write(prepRes.stdout);
        if (prepRes.status !== 0) {
          throw new Error("sbx-wt: harness prep failed in " + name);
        }
      }
      const pushCode = pushWorktree(ctx, state, false);
      if (pushCode !== 0) {
        throw new Error("sbx-wt: initial push failed");
      }
      return 0;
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
  });
}

function cmdPush(ctx: RepoContext, args: string[]): number {
  let force = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") force = true;
    else {
      console.error("sbx-wt push: unknown option: " + args[i]);
      return 2;
    }
  }
  return withFileLock(ctx.lockFile, () => {
    const state = loadState(ctx);
    if (!state) {
      console.error("sbx-wt: no sandbox bound for this worktree; run 'sbx-wt up' first.");
      return 1;
    }
    if (state.deleteToken) {
      cancelPendingDelete(state.name, ctx, state);
    }
    return pushWorktree(ctx, state, force);
  });
}

function cmdExec(ctx: RepoContext, args: string[]): number {
  const cmdArgs = args[0] === "--" ? args.slice(1) : args;
  if (cmdArgs.length === 0) {
    console.error("sbx-wt exec: missing command (usage: sbx-wt exec <cmd...>)");
    return 2;
  }
  const state = loadState(ctx);
  if (!state) {
    console.error("sbx-wt: no sandbox bound for this worktree; run 'sbx-wt up' first.");
    return 1;
  }
  if (state.deleteToken) {
    withFileLock(ctx.lockFile, () => {
      const fresh = loadState(ctx);
      if (fresh && fresh.deleteToken) {
        cancelPendingDelete(fresh.name, ctx, fresh);
      }
    });
  }
  const sbxArgs =
    cmdArgs.length === 1
      ? [
          "--cloud",
          "--no-input",
          "exec",
          "-w",
          state.remoteDir,
          state.name,
          "bash",
          "-lc",
          ". /etc/sandbox-persistent.sh 2>/dev/null || true\n" + cmdArgs[0],
        ]
      : [
          "--cloud",
          "--no-input",
          "exec",
          "-w",
          state.remoteDir,
          state.name,
          "bash",
          "-lc",
          '. /etc/sandbox-persistent.sh 2>/dev/null || true; exec "$@"',
          "--",
          ...cmdArgs,
        ];
  const res = spawnSync(sbxBin(), sbxArgs, { stdio: "inherit" });
  if (res.error) {
    console.error("sbx-wt exec: " + res.error.message);
    return 1;
  }
  return res.status ?? 1;
}

function validateRelativePath(p: string): void {
  if (!p || isAbsolute(p)) {
    throw new Error("sbx-wt pull: path must be relative to repo root: " + p);
  }
  const parts = p.split("/");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === "..") {
      throw new Error("sbx-wt pull: parent traversal not allowed: " + p);
    }
  }
}

function cmdPull(ctx: RepoContext, args: string[]): number {
  const paths = args[0] === "--" ? args.slice(1) : args;
  if (paths.length === 0) {
    console.error("sbx-wt pull: missing path(s) (usage: sbx-wt pull <path...>)");
    return 2;
  }
  for (let i = 0; i < paths.length; i++) {
    validateRelativePath(paths[i]);
  }
  return withFileLock(ctx.lockFile, () => {
    const state = loadState(ctx);
    if (!state) {
      console.error("sbx-wt: no sandbox bound for this worktree; run 'sbx-wt up' first.");
      return 1;
    }
    if (state.deleteToken) {
      cancelPendingDelete(state.name, ctx, state);
    }
    const res = runText(
      "bash",
      [
        "-c",
        'set -o pipefail; sbx="$1"; name="$2"; rdir="$3"; shift 3; "$sbx" --cloud --no-input exec "$name" tar -cf - -C "$rdir" -- "$@" | tar -xf -',
        "--",
        sbxBin(),
        state.name,
        state.remoteDir,
        ...paths,
      ],
      ctx.repoRoot,
    );
    checkAuthCooldown(res.stderr + "\n" + res.stdout);
    if (res.status !== 0) {
      console.error("sbx-wt pull: failed: " + (res.stderr || res.stdout).trim());
      return 1;
    }
    console.log("sbx-wt: pulled " + String(paths.length) + " path(s) from " + state.name);
    return 0;
  });
}

function cmdPreCommit(ctx: RepoContext): number {
  const state = loadState(ctx);
  if (!state) {
    console.error("sbx-wt: no sandbox bound for this worktree; run 'sbx-wt up' first.");
    return 1;
  }
  if (state.deleteToken) {
    withFileLock(ctx.lockFile, () => {
      const fresh = loadState(ctx);
      if (fresh && fresh.deleteToken) {
        cancelPendingDelete(fresh.name, ctx, fresh);
      }
    });
  }

  const headBefore = headTreeOid(ctx.repoRoot);
  const stagedRes = runText("git", ["write-tree"], ctx.repoRoot, process.env);
  if (stagedRes.status !== 0 || !stagedRes.stdout.trim()) {
    console.error("sbx-wt pre-commit: git write-tree failed: " + stagedRes.stderr.trim());
    return 1;
  }
  const stagedTree = stagedRes.stdout.trim();
  assertNoSubmodules(ctx.repoRoot, stagedTree);

  const includeOids = headBefore ? [stagedTree, headBefore] : [stagedTree];
  const excludeOids = state.lastTree ? [state.lastTree] : [];

  const tmp = mkdtempSync(join(tmpdir(), "sbx-wt-precommit-"));
  const packPath = join(tmp, "staged.pack");
  const diffPath = join(tmp, "staged.diff");

  try {
    writePackFile(ctx.repoRoot, includeOids, excludeOids, packPath);

    const remoteScript = [
      "set -eu",
      "unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES",
      'base="$1"',
      'staged="$2"',
      'head_tree="$3"',
      "tmp=$(mktemp -d)",
      'trap \'rm -rf "$tmp"\' EXIT',
      'mkdir -p "$tmp/repo"',
      'cd "$tmp/repo"',
      "git init -q",
      "git config user.name sbx-wt",
      "git config user.email sbx-wt@local",
      'if [ -d "$base/.git/objects" ]; then',
      '  printf \'%s\\n\' "$base/.git/objects" > .git/objects/info/alternates',
      "fi",
      "git index-pack --stdin >/dev/null",
      'if [ -n "$head_tree" ]; then',
      '  hcid=$(printf \'head\\n\' | git commit-tree "$head_tree")',
      '  git update-ref HEAD "$hcid"',
      "fi",
      'git read-tree --reset -u "$staged"',
      'if [ -d "$base/node_modules" ] && [ ! -e "$tmp/repo/node_modules" ]; then',
      '  ln -s "$base/node_modules" "$tmp/repo/node_modules"',
      "fi",
      'if [ -d "$base/apps/web/node_modules" ] && [ -d "$tmp/repo/apps/web" ] && [ ! -e "$tmp/repo/apps/web/node_modules" ]; then',
      '  ln -s "$base/apps/web/node_modules" "$tmp/repo/apps/web/node_modules"',
      "fi",
      "if [ -r /etc/sandbox-persistent.sh ]; then . /etc/sandbox-persistent.sh; fi",
      "if [ ! -x ./.githooks/pre-commit ]; then",
      '  echo "sbx-wt: ./.githooks/pre-commit missing or not executable in staged tree" >&2',
      "  exit 1",
      "fi",
      "MEKUGI_SBX_REMOTE=1 ./.githooks/pre-commit 1>&2",
      "after=$(git write-tree)",
      'if [ "$after" != "$staged" ]; then',
      '  git diff --binary "$staged" "$after"',
      "  exit " + String(PRECOMMIT_CHANGED_EXIT),
      "fi",
    ].join("\n");

    const res = spawnSync(
      "sh",
      [
        "-c",
        'exec "$1" --cloud --no-input exec -i "$2" sh -lc "$3" -- "$4" "$5" "$6" < "$7" > "$8"',
        "--",
        sbxBin(),
        state.name,
        remoteScript,
        state.remoteDir,
        stagedTree,
        headBefore,
        packPath,
        diffPath,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    if (res.error) {
      console.error("sbx-wt pre-commit: " + res.error.message);
      return 1;
    }

    const code = res.status ?? 1;
    if (code === 0) return 0;

    if (code === PRECOMMIT_CHANGED_EXIT) {
      const headAfter = headTreeOid(ctx.repoRoot);
      const stagedAfterRes = runText("git", ["write-tree"], ctx.repoRoot, process.env);
      const stagedAfter = stagedAfterRes.status === 0 ? stagedAfterRes.stdout.trim() : "";
      if (headAfter !== headBefore || stagedAfter !== stagedTree) {
        console.error("sbx-wt pre-commit: local HEAD or index changed while remote hook ran; refusing to apply diff.");
        return 1;
      }
      const applyRes = runText("git", ["apply", "--index", diffPath], ctx.repoRoot, process.env);
      if (applyRes.status !== 0) {
        console.error("sbx-wt pre-commit: failed to apply remote hook changes: " + applyRes.stderr.trim());
        return 1;
      }
      console.error("sbx-wt: remote pre-commit updated staged files locally; review and retry commit.");
      return 1;
    }

    return code;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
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

function cmdDown(ctx: RepoContext, args: string[]): number {
  let now = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--now") now = true;
    else {
      console.error("sbx-wt down: unknown option: " + args[i]);
      return 2;
    }
  }
  return withFileLock(ctx.lockFile, () => {
    const state = loadState(ctx);
    if (!state) {
      console.log("sbx-wt: no sandbox bound for this worktree");
      return 0;
    }
    if (state.keep) {
      withFileLock(controlLockPath(), () => {
        const res = runSbxText(["stop", state.name]);
        if (res.status !== 0) {
          throw new Error("sbx-wt: failed to stop " + state.name + ": " + (res.stderr || res.stdout).trim());
        }
      });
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
      console.log("sbx-wt: deleted " + state.name);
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
    console.log(
      "sbx-wt: scheduled deletion of " +
        state.name +
        " in " +
        formatDelay(delay) +
        " (run 'sbx-wt down --now' to delete immediately)",
    );
    return 0;
  });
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
        const s = JSON.parse(readFileSync(pending.stateFile, "utf8")) as SbxState;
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

  if (sub === "up") return cmdUp(ctx, rest);
  if (sub === "push") return cmdPush(ctx, rest);
  if (sub === "exec") return cmdExec(ctx, rest);
  if (sub === "pre-commit") return cmdPreCommit(ctx);
  if (sub === "pull") return cmdPull(ctx, rest);
  if (sub === "status") return cmdStatus(ctx);
  if (sub === "down") return cmdDown(ctx, rest);

  console.error("sbx-wt: unknown command: " + sub);
  console.error(HELP);
  return 2;
}

try {
  process.exitCode = main();
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(msg);
  process.exitCode = 1;
}
