import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { additionalContext } from "./lib/hook_response.ts";
import { asString, handleVersion, isRecord, programArgs, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { withLockedDir } from "./lib/locked_state.ts";
import { digest, eventSessionId, hasLiveCommandSession, pruneOldEntries } from "./lib/session_scope.ts";
import { resourceWarning } from "./resource_watch.ts";

export const VERSION = "2.0.0";

const SHA_RE = /^[0-9a-f]{40,64}$/i;
const MAX_FILES_SHOWN = 5;
const MAX_COMMITS_SHOWN = 5;
const MAX_LANDINGS_STORED = 100;
const MAX_CENTRAL_SEARCHES = 3;

const WORKTREE_LOCAL_MUTATORS = new Set([
  "commit",
  "merge",
  "rebase",
  "cherry-pick",
  "revert",
  "reset",
  "pull",
  "am",
]);

const GIT_FLAGS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--super-prefix",
]);

type RepoInfo = {
  commonDir: string;
  gitDir: string;
  isLinkedWorktree: boolean;
  worktreeRoot: string;
};

type PreToolSnapshot = {
  mainSha: string;
  headSha?: string;
  toolGitDir?: string;
  command?: string;
  isLinkedWorktree: boolean;
  atMs: number;
};

type PendingRange = {
  fromSha: string;
  toSha: string;
};

type RepoState = {
  worktreeRoot?: string;
  branch: string;
  lastSeenSha: string;
  preTool?: PreToolSnapshot;
  pendingRange?: PendingRange;
};

type SessionState = {
  repos: Record<string, RepoState>;
};

type LandingRecord = {
  fromSha?: string;
  sha: string;
  sessionId?: string;
  harness?: string;
  centralTaskId?: string;
  atMs: number;
};

type CommitAttribution = {
  centralTaskId?: string;
  sessionId?: string;
  harness?: string;
  summary?: string;
};

type CommitInfo = {
  sha: string;
  subject: string;
};

function safeRealpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

export function resolveGitRepo(startDir: string): RepoInfo | null {
  let dir = safeRealpath(startDir);
  while (true) {
    const dotGit = path.join(dir, ".git");
    let stat: fs.Stats | null = null;
    try {
      stat = fs.lstatSync(dotGit);
    } catch {
      stat = null;
    }
    if (stat) {
      if (stat.isDirectory()) {
        const gitDir = safeRealpath(dotGit);
        return {
          commonDir: gitDir,
          gitDir,
          isLinkedWorktree: false,
          worktreeRoot: dir,
        };
      }
      if (stat.isFile()) {
        try {
          const content = fs.readFileSync(dotGit, "utf8");
          const firstLine = content.split(/\r?\n/)[0]?.trim() ?? "";
          if (firstLine.startsWith("gitdir:")) {
            const rawGitDir = firstLine.slice("gitdir:".length).trim();
            const resolvedGitDir = path.isAbsolute(rawGitDir)
              ? rawGitDir
              : path.resolve(dir, rawGitDir);
            const gitDir = safeRealpath(resolvedGitDir);
            let commonDir = gitDir;
            const commonFile = path.join(gitDir, "commondir");
            try {
              const rawCommon = fs.readFileSync(commonFile, "utf8").trim();
              if (rawCommon.length > 0) {
                const resolvedCommon = path.isAbsolute(rawCommon)
                  ? rawCommon
                  : path.resolve(gitDir, rawCommon);
                commonDir = safeRealpath(resolvedCommon);
              }
            } catch {
              // No commondir file means gitDir is itself the common dir.
            }
            return {
              commonDir,
              gitDir,
              isLinkedWorktree: commonDir !== gitDir,
              worktreeRoot: dir,
            };
          }
        } catch {
          return null;
        }
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

const packedRefsCache = new Map<string, Map<string, string>>();

function loadPackedRefs(commonDir: string): Map<string, string> {
  const cached = packedRefsCache.get(commonDir);
  if (cached) return cached;
  const refs = new Map<string, string>();
  const packedPath = path.join(commonDir, "packed-refs");
  try {
    const content = fs.readFileSync(packedPath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      if (line.length === 0 || line.startsWith("#") || line.startsWith("^")) continue;
      const space = line.indexOf(" ");
      if (space <= 0) continue;
      const sha = line.slice(0, space).trim();
      const name = line.slice(space + 1).trim();
      if (name.length > 0 && SHA_RE.test(sha)) {
        refs.set(name, sha.toLowerCase());
      }
    }
  } catch {
    // No packed-refs.
  }
  packedRefsCache.set(commonDir, refs);
  return refs;
}

export function readRefSha(commonDir: string, refName: string, depth = 0): string | null {
  if (depth > 5) return null;
  const loosePath = path.join(commonDir, refName);
  try {
    const raw = fs.readFileSync(loosePath, "utf8").trim();
    if (raw.startsWith("ref:")) {
      const target = raw.slice("ref:".length).trim();
      return target.length > 0 ? readRefSha(commonDir, target, depth + 1) : null;
    }
    if (SHA_RE.test(raw)) {
      return raw.toLowerCase();
    }
  } catch {
    // Fall through to packed-refs.
  }

  const packed = loadPackedRefs(commonDir);
  return packed.get(refName) ?? null;
}

export function resolveMainBranch(commonDir: string): { branch: string; sha: string } | null {
  const mainSha = readRefSha(commonDir, "refs/heads/main");
  if (mainSha) {
    return { branch: "main", sha: mainSha };
  }

  // Check origin/HEAD symbolic ref if main does not exist.
  try {
    const originHead = fs.readFileSync(path.join(commonDir, "refs", "remotes", "origin", "HEAD"), "utf8").trim();
    const prefix = "ref: refs/remotes/origin/";
    if (originHead.startsWith(prefix)) {
      const branch = originHead.slice(prefix.length).trim();
      if (branch.length > 0) {
        const sha = readRefSha(commonDir, `refs/heads/${branch}`);
        if (sha) {
          return { branch, sha };
        }
      }
    }
  } catch {
    // Ignore missing origin/HEAD.
  }

  const masterSha = readRefSha(commonDir, "refs/heads/master");
  if (masterSha) {
    return { branch: "master", sha: masterSha };
  }

  return null;
}

export function readHeadSha(gitDir: string, commonDir: string): string | null {
  try {
    const raw = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (raw.startsWith("ref:")) {
      const target = raw.slice("ref:".length).trim();
      return target.length > 0 ? readRefSha(commonDir, target) : null;
    }
    if (SHA_RE.test(raw)) {
      return raw.toLowerCase();
    }
  } catch {
    // Missing or unreadable HEAD.
  }
  return null;
}

function tokenizeSimple(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  let escape = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (quote === "'" || quote === "`") {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "(" || ch === ")") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      tokens.push(";");
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function isWorktreePathHint(target: string): boolean {
  const normalized = target.replace(/\\/g, "/");
  return normalized.includes("/.worktrees/") || normalized.startsWith(".worktrees/");
}

export function commandCanMutateMain(
  command: string,
  isLinkedWorktree: boolean,
  mainBranch: string,
  depth = 0,
): boolean {
  if (!command || depth > 2 || !/\bgit\b/.test(command)) {
    return false;
  }

  const tokens = tokenizeSimple(command);
  for (const tok of tokens) {
    if (tok !== command && /\s/.test(tok) && /\bgit\b/.test(tok)) {
      if (commandCanMutateMain(tok, isLinkedWorktree, mainBranch, depth + 1)) {
        return true;
      }
    }
  }
  let sawCd = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i] ?? "";
    if (tok === "cd") {
      sawCd = true;
      continue;
    }
    if (tok !== "git" && !tok.endsWith("/git")) {
      continue;
    }

    let hasExplicitDir = false;
    let explicitDirTarget = "";
    let subcommand = "";
    const subArgs: string[] = [];

    let j = i + 1;
    while (j < tokens.length && tokens[j] !== ";") {
      const arg = tokens[j] ?? "";
      if (!subcommand) {
        if (GIT_FLAGS_WITH_VALUE.has(arg)) {
          hasExplicitDir = hasExplicitDir || arg === "-C" || arg === "--git-dir" || arg === "--work-tree";
          const nextVal = tokens[j + 1] ?? "";
          if (arg === "-C") explicitDirTarget = nextVal;
          j += 2;
          continue;
        }
        if (
          arg.startsWith("--git-dir=") ||
          arg.startsWith("--work-tree=") ||
          arg.startsWith("-C")
        ) {
          hasExplicitDir = true;
          if (arg.startsWith("-C") && arg.length > 2) {
            explicitDirTarget = arg.slice(2);
          }
          j += 1;
          continue;
        }
        if (arg.startsWith("-")) {
          j += 1;
          continue;
        }
        subcommand = arg;
        j += 1;
        continue;
      }
      subArgs.push(arg);
      j += 1;
    }
    i = j;

    if (!subcommand) continue;

    if (subcommand === "update-ref" || subcommand === "replace") {
      return true;
    }
    if (subcommand === "branch") {
      const hasMutFlag = subArgs.some(
        (a) =>
          a === "-f" ||
          a === "--force" ||
          a === "-m" ||
          a === "-M" ||
          a === "-c" ||
          a === "-C" ||
          a === mainBranch,
      );
      if (hasMutFlag) return true;
      continue;
    }
    if (subcommand === "fetch") {
      if (subArgs.some((a) => !a.startsWith("-") && a.includes(":"))) {
        return true;
      }
      continue;
    }
    if (subcommand === "push") {
      if (subArgs.some((a) => a === "." || a.startsWith("/") || a.startsWith("./") || a.startsWith("../"))) {
        return true;
      }
      continue;
    }
    if (WORKTREE_LOCAL_MUTATORS.has(subcommand)) {
      if (isLinkedWorktree) {
        if (sawCd || (hasExplicitDir && !isWorktreePathHint(explicitDirTarget))) {
          return true;
        }
      } else {
        if (hasExplicitDir && explicitDirTarget.length > 0 && isWorktreePathHint(explicitDirTarget)) {
          continue;
        }
        return true;
      }
    }
  }

  return false;
}

function isAncestor(commonDir: string, ancestor: string, descendant: string): boolean {
  if (ancestor === descendant) return true;
  const res = runCommand(
    ["git", "--git-dir", commonDir, "merge-base", "--is-ancestor", ancestor, descendant],
  );
  return res.status === 0;
}

function isSelfAuthoredChange(
  commonDir: string,
  mainBranch: string,
  preTool: PreToolSnapshot,
  postMainSha: string,
  postHeadSha: string | null,
): boolean {
  if (preTool.isLinkedWorktree && !isAncestor(commonDir, postMainSha, preTool.mainSha)) {
    if (preTool.headSha && isAncestor(commonDir, postMainSha, preTool.headSha)) {
      return true;
    }
    if (postHeadSha && isAncestor(commonDir, postMainSha, postHeadSha)) {
      return true;
    }
    if (
      preTool.headSha &&
      preTool.headSha !== preTool.mainSha &&
      !isAncestor(commonDir, preTool.headSha, preTool.mainSha) &&
      isAncestor(commonDir, preTool.headSha, postMainSha)
    ) {
      return true;
    }
  }

  if (preTool.command && commandCanMutateMain(preTool.command, preTool.isLinkedWorktree, mainBranch)) {
    return true;
  }

  return false;
}

function xdgStateHome(): string {
  return process.env.XDG_STATE_HOME
    || path.join(process.env.HOME || os.homedir(), ".local", "state");
}

function stateRootDir(): string {
  return path.join(xdgStateHome(), "main-branch-watch");
}

function centralStateRootDir(): string {
  return path.join(xdgStateHome(), "central");
}

function readCentralSession(rawSessionId: string): { workId?: string; client?: string } | null {
  if (!rawSessionId || rawSessionId.includes("/") || rawSessionId.includes("..")) {
    return null;
  }
  const sessionFile = path.join(centralStateRootDir(), "sessions", `${rawSessionId}.json`);
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
    if (!isRecord(parsed)) return null;
    const workId = asString(parsed.work_id);
    const client = asString(parsed.client);
    return {
      workId: workId && workId.length > 0 ? workId : undefined,
      client: client && client.length > 0 ? client : undefined,
    };
  } catch {
    return null;
  }
}

function readCentralWorkSummary(workId: string): { title?: string; client?: string; sessionId?: string } | null {
  if (!workId || workId.includes("/") || workId.includes("..")) {
    return null;
  }
  const cacheFile = path.join(centralStateRootDir(), "work-cache", `${workId}.json`);
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (!isRecord(parsed)) return null;
    const title = asString(parsed.title);
    const client = asString(parsed.client);
    const sessionRef = asString(parsed.session_ref);
    return {
      title: title && title.length > 0 ? title : undefined,
      client: client && client.length > 0 ? client : undefined,
      sessionId: sessionRef ? stripSessionPrefix(sessionRef, client) : undefined,
    };
  } catch {
    return null;
  }
}

function stripSessionPrefix(sessionRef: string, client?: string): string {
  if (client && sessionRef.startsWith(`${client}:`)) {
    return sessionRef.slice(client.length + 1);
  }
  const colon = sessionRef.indexOf(":");
  if (colon > 0 && colon <= 12) {
    return sessionRef.slice(colon + 1);
  }
  return sessionRef;
}

function resolveCentralBin(): string {
  const localBin = path.join(process.env.HOME || os.homedir(), ".local", "bin", "central");
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "central");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  try {
    fs.accessSync(localBin, fs.constants.X_OK);
    return localBin;
  } catch {
    return "central";
  }
}

function searchCentralForCommit(shortSha: string, repoRoot: string): CommitAttribution | null {
  const bin = resolveCentralBin();
  const res = runCommand([bin, "search", "--limit", "5", shortSha]);
  if (res.status !== 0 || !res.stdout.trim()) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.stdout);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.work_items)) {
    return null;
  }

  const normalizedRoot = safeRealpath(repoRoot);
  let fallback: Record<string, unknown> | null = null;
  let best: Record<string, unknown> | null = null;

  for (const item of parsed.work_items) {
    if (!isRecord(item)) continue;
    const id = asString(item.id);
    if (!id) continue;
    const itemCwd = asString(item.cwd);
    const note = asString(item.note) ?? "";
    const title = asString(item.title) ?? "";
    const mentionsSha = note.includes(shortSha) || title.includes(shortSha);
    const sameRepo = itemCwd
      ? safeRealpath(itemCwd) === normalizedRoot || safeRealpath(itemCwd).startsWith(`${normalizedRoot}${path.sep}`)
      : false;
    if (sameRepo && mentionsSha) {
      best = item;
      break;
    }
    if (!best && sameRepo) {
      best = item;
    }
    if (!fallback) {
      fallback = item;
    }
  }

  const chosen = best ?? fallback;
  if (!chosen) return null;

  const centralTaskId = asString(chosen.id);
  const harness = asString(chosen.client);
  const sessionRef = asString(chosen.session_ref);
  const summary = asString(chosen.title);
  return {
    centralTaskId: centralTaskId && centralTaskId.length > 0 ? centralTaskId : undefined,
    harness: harness && harness.length > 0 ? harness : undefined,
    sessionId: sessionRef ? stripSessionPrefix(sessionRef, harness) : undefined,
    summary: summary && summary.length > 0 ? summary : undefined,
  };
}

function landingsDirForRepo(commonDir: string): string {
  return path.join(stateRootDir(), "landings", digest(commonDir));
}

function readLandingsFile(filePath: string): LandingRecord[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(parsed)) return [];
    const out: LandingRecord[] = [];
    for (const item of parsed) {
      if (!isRecord(item)) continue;
      const sha = asString(item.sha);
      if (!sha) continue;
      out.push({
        sha,
        fromSha: asString(item.fromSha),
        sessionId: asString(item.sessionId),
        harness: asString(item.harness),
        centralTaskId: asString(item.centralTaskId),
        atMs: typeof item.atMs === "number" ? item.atMs : 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function writeJsonFile(filePath: string, data: SessionState | LandingRecord[]): void {
  try {
    const tmp = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch {
    // Best-effort state persistence.
  }
}

function recordSelfLanding(
  commonDir: string,
  fromSha: string,
  toSha: string,
  rawSessionId: string,
  clientFlag?: string,
): void {
  const centralSess = readCentralSession(rawSessionId);
  const harness = clientFlag ?? centralSess?.client;
  const centralTaskId = centralSess?.workId;

  const revRes = runCommand(
    ["git", "--git-dir", commonDir, "rev-list", "--max-count=20", `${fromSha}..${toSha}`],
  );
  const shas: string[] = [];
  if (revRes.status === 0) {
    for (const line of revRes.stdout.trim().split(/\r?\n/)) {
      const trimmed = line.trim().toLowerCase();
      if (SHA_RE.test(trimmed)) shas.push(trimmed);
    }
  }
  if (!shas.includes(toSha.toLowerCase())) {
    shas.unshift(toSha.toLowerCase());
  }

  const now = Date.now();
  try {
    withLockedDir(landingsDirForRepo(commonDir), (lockedDir) => {
      const filePath = path.join(lockedDir, "landings.json");
      const existing = readLandingsFile(filePath);
      const filtered = existing.filter((r) => !shas.includes(r.sha));
      for (const sha of shas) {
        filtered.push({
          sha,
          fromSha: sha === toSha ? fromSha : undefined,
          sessionId: rawSessionId,
          harness,
          centralTaskId,
          atMs: now,
        });
      }
      const trimmed = filtered.length > MAX_LANDINGS_STORED
        ? filtered.slice(filtered.length - MAX_LANDINGS_STORED)
        : filtered;
      writeJsonFile(filePath, trimmed);
    });
  } catch {
    // Best-effort landing recording.
  }
}

function loadLandingsMap(commonDir: string): Map<string, LandingRecord> {
  const map = new Map<string, LandingRecord>();
  const filePath = path.join(landingsDirForRepo(commonDir), "landings.json");
  for (const record of readLandingsFile(filePath)) {
    map.set(record.sha, record);
  }
  return map;
}

function resolveCommitAttribution(
  sha: string,
  repoRoot: string,
  landings: Map<string, LandingRecord>,
  searchBudget: { remaining: number },
): CommitAttribution | null {
  const local = landings.get(sha.toLowerCase());
  if (local) {
    let centralTaskId = local.centralTaskId;
    let harness = local.harness;
    const sessionId = local.sessionId;
    let summary: string | undefined;

    if (!centralTaskId && sessionId) {
      const sess = readCentralSession(sessionId);
      if (sess?.workId) centralTaskId = sess.workId;
      if (!harness && sess?.client) harness = sess.client;
    }
    if (centralTaskId) {
      const work = readCentralWorkSummary(centralTaskId);
      if (work?.title) summary = work.title;
      if (!harness && work?.client) harness = work.client;
    }
    if (centralTaskId || sessionId || harness || summary) {
      return { centralTaskId, sessionId, harness, summary };
    }
  }

  if (searchBudget.remaining > 0) {
    searchBudget.remaining -= 1;
    const found = searchCentralForCommit(sha.slice(0, 8), repoRoot);
    if (found) {
      return found;
    }
  }

  return null;
}

function listCommits(commonDir: string, oldSha: string, newSha: string): CommitInfo[] {
  const logRes = runCommand([
    "git",
    "--git-dir",
    commonDir,
    "log",
    "--format=%H%x00%s",
    "--no-decorate",
    "-n",
    String(MAX_COMMITS_SHOWN),
    `${oldSha}..${newSha}`,
  ]);
  if (logRes.status !== 0) return [];
  const commits: CommitInfo[] = [];
  for (const line of logRes.stdout.trim().split(/\r?\n/)) {
    if (!line) continue;
    const sep = line.indexOf("\0");
    if (sep < 0) continue;
    const sha = line.slice(0, sep).trim().toLowerCase();
    const subject = line.slice(sep + 1).trim();
    if (SHA_RE.test(sha)) {
      commits.push({ sha, subject });
    }
  }
  return commits;
}

function formatAttributionLines(
  commit: CommitInfo,
  attr: CommitAttribution | null,
): string[] {
  const lines: string[] = [`- ${commit.sha.slice(0, 8)} ${commit.subject}`];
  if (!attr) return lines;

  if (attr.summary && attr.summary !== commit.subject) {
    lines.push(`  Summary: ${attr.summary}`);
  }
  const metaParts: string[] = [];
  if (attr.centralTaskId) {
    metaParts.push(`Central task: ${attr.centralTaskId}`);
  }
  if (attr.harness) {
    metaParts.push(`harness: ${attr.harness}`);
  }
  if (attr.sessionId) {
    metaParts.push(`session: ${attr.sessionId}`);
  }
  if (metaParts.length > 0) {
    lines.push(`  ${metaParts.join(" | ")}`);
  }
  return lines;
}

// A stale branch has not edited every file changed upstream. Count only
// work since its fork from either tip, plus staged, unstaged and new files.
function worktreePaths(root: string, oldSha: string, newSha: string): Set<string> | null {
  const git = ["git", "--no-optional-locks", "-C", root];
  const base = runCommand([...git, "merge-base", "HEAD", oldSha, newSha]);
  if (base.status !== 0) return null;
  const committed = runCommand([...git, "diff", "--name-only", "-z", "--no-renames", base.stdout.trim(), "HEAD", "--"]);
  const local = runCommand([...git, "status", "--porcelain=v1", "-z", "--no-renames", "-uall"]);
  if (committed.status !== 0 || local.status !== 0) return null;
  const files = new Set(committed.stdout.split("\0"));
  for (const entry of local.stdout.split("\0")) {
    if (entry.length > 3) files.add(entry.slice(3));
  }
  return files;
}

function displayPath(file: string): string {
  return /[\x00-\x1f\x7f]/.test(file) ? JSON.stringify(file) : file;
}

function contentDelta(
  commonDir: string, root: string, oldSha: string, newSha: string,
): string[] {
  const inspect = `Inspect: git diff ${oldSha.slice(0, 8)} ${newSha.slice(0, 8)}`;
  const trees = runCommand([
    "git", "--git-dir", commonDir, "rev-parse", `${oldSha}^{tree}`, `${newSha}^{tree}`,
  ]);
  const ids = trees.stdout.trim().split(/\s+/);
  if (trees.status === 0 && ids.length === 2 && ids[0] === ids[1]) {
    return ["Identical tree. Realign if needed; do not replay landed changes."];
  }
  const diff = runCommand([
    "git", "--git-dir", commonDir, "diff", "--no-relative", "--raw", "--numstat", "-z", "--find-renames",
    "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", oldSha, newSha, "--",
  ]);
  const unavailable = ["Content comparison unavailable.", inspect];
  if (diff.status !== 0 || !diff.stdout) return unavailable;

  // Git emits raw status records first, then numstat records in the same
  // order. With -z a rename has two extra fields after its line counts.
  const fields = diff.stdout.split("\0");
  const files: { status: string; file: string; dest: string }[] = [];
  let i = 0;
  while (i < fields.length && fields[i].startsWith(":")) {
    const header = fields[i++];
    const status = header.charAt(header.lastIndexOf(" ") + 1);
    if (i + 1 >= fields.length) return unavailable;
    const file = fields[i++];
    const dest = status === "R" ? fields[i++] : file;
    files.push({ status, file, dest });
  }
  if (!files.length) return unavailable;
  const local = worktreePaths(root, oldSha, newSha);
  const overlaps: string[] = [];
  const others: string[] = [];
  let overlapCount = 0;
  let additions = 0;
  let deletions = 0;
  for (const change of files) {
    if (i >= fields.length) return unavailable;
    const counts = fields[i].split("\t");
    i += change.status === "R" ? 3 : 1;
    if (counts.length < 3) return unavailable;
    const binary = counts[0] === "-";
    if (!binary) {
      additions += Number(counts[0]);
      deletions += Number(counts[1]);
    }
    const overlap = local && (local.has(change.file) || local.has(change.dest));
    if (overlap) overlapCount++;
    const rows = overlap ? overlaps : others;
    if (rows.length >= MAX_FILES_SHOWN) continue;
    const name = change.status === "R"
      ? `${displayPath(change.file)} → ${displayPath(change.dest)}` : displayPath(change.file);
    const size = binary ? "binary" : `+${counts[0]} −${counts[1]}`;
    rows.push(`  ${change.status}  ${name}  ${size}${overlap ? " [overlap]" : ""}`);
  }

  const count = files.length;
  const lines = [`${count} file${count === 1 ? "" : "s"} changed (+${additions} −${deletions})`];
  lines.push(...overlaps.concat(others).slice(0, MAX_FILES_SHOWN));
  if (count > MAX_FILES_SHOWN) lines.push(`  … and ${count - MAX_FILES_SHOWN} more`);
  if (!local) lines.push("Worktree overlap unknown.");
  else if (overlapCount) {
    lines.push(`${overlapCount} file${overlapCount === 1 ? " overlaps" : "s overlap"} your work.`);
  }
  lines.push(inspect);
  return lines;
}

function formatNotification(
  commonDir: string,
  repoRoot: string,
  branch: string,
  oldSha: string,
  newSha: string,
  worktreeRoot: string,
): string {
  const tips = `${oldSha.slice(0, 8)} → ${newSha.slice(0, 8)}`;
  const countRes = runCommand([
    "git", "--git-dir", commonDir, "rev-list", "--left-right", "--count", `${oldSha}...${newSha}`,
  ]);
  const counts = countRes.stdout.trim().split(/\s+/);
  if (countRes.status !== 0 || counts.length !== 2) {
    return `Git: ${branch} moved · ${tips}\nHistory comparison unavailable.`;
  }
  const before = Number(counts[0]);
  const after = Number(counts[1]);
  const landings = loadLandingsMap(commonDir);
  if (!before) {
    const lines = [`Git: ${branch} advanced · ${after} new commit${after === 1 ? "" : "s"} · ${tips}`];
    const budget = { remaining: MAX_CENTRAL_SEARCHES };
    const commits = listCommits(commonDir, oldSha, newSha);
    for (const commit of commits) {
      const attr = resolveCommitAttribution(commit.sha, repoRoot, landings, budget);
      lines.push(...formatAttributionLines(commit, attr));
    }
    if (after > commits.length) lines.push(`… and ${after - commits.length} more`);
    return lines.join("\n");
  }

  const change = after
    ? `history rewritten · ${before} → ${after} commits`
    : `rewound · ${before} commit${before === 1 ? "" : "s"} removed from branch`;
  const lines = [`Git: ${branch} ${change}`, tips];
  lines.push(...contentDelta(commonDir, worktreeRoot, oldSha, newSha));
  if (!after) {
    lines.push(`Removed from ${branch}:`);
    const removed = listCommits(commonDir, newSha, oldSha);
    for (const commit of removed) lines.push(`  ${commit.sha.slice(0, 8)} ${commit.subject}`);
    if (before > removed.length) lines.push(`  … and ${before - removed.length} more`);
    lines.push("Check for missing work before integrating.");
  }
  // A tip's author need not be the session that moved the ref.
  const actor = landings.get(newSha);
  if (actor?.fromSha === oldSha && actor.sessionId) {
    const who = actor.harness ? `${actor.harness}:${actor.sessionId}` : actor.sessionId;
    lines.push(`By: ${who}${actor.centralTaskId ? " · Central: " + actor.centralTaskId : ""}`);
  }
  return lines.join("\n");
}

function resolveSessionIdentity(
  event: Record<string, unknown>,
  isAntigravity: boolean,
): { stateKey: string; rawSessionId: string } | null {
  const std = eventSessionId(event);
  if (std) {
    return { stateKey: std, rawSessionId: std };
  }
  if (isAntigravity) {
    const conv = asString(event.conversationId) ?? asString(event.conversation_id);
    if (conv && conv.length > 0) {
      return { stateKey: `agy:${conv}`, rawSessionId: conv };
    }
  }
  return null;
}

function resolveEventCwd(event: Record<string, unknown>, isAntigravity: boolean): string {
  if (isAntigravity) {
    const paths = event.workspacePaths;
    if (Array.isArray(paths)) {
      const first = asString(paths[0]);
      if (first && path.isAbsolute(first)) return first;
    }
  }
  const cwd = asString(event.cwd);
  if (cwd && path.isAbsolute(cwd)) return cwd;
  return process.cwd();
}

function parseMaybeRecord(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (isRecord(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function extractToolArgs(event: Record<string, unknown>): Record<string, unknown> | null {
  const direct = parseMaybeRecord(event.tool_input) ?? parseMaybeRecord(event.toolInput);
  if (direct) return direct;
  const toolCall = parseMaybeRecord(event.toolCall);
  if (toolCall) {
    const args = parseMaybeRecord(toolCall.args);
    if (args) {
      const nested = parseMaybeRecord(args.Arguments);
      return nested ?? args;
    }
  }
  return null;
}

function commandFieldToString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const parts = value.filter((item): item is string => typeof item === "string");
    if (parts.length > 0) return parts.join(" ");
  }
  return undefined;
}

function extractCommand(event: Record<string, unknown>): string {
  const input = extractToolArgs(event);
  if (!input) return "";
  return (
    commandFieldToString(input.command) ??
    commandFieldToString(input.cmd) ??
    commandFieldToString(input.code) ??
    commandFieldToString(input.CommandLine) ??
    ""
  );
}

function extractToolWorkdir(event: Record<string, unknown>): string | undefined {
  const input = extractToolArgs(event);
  if (!input) return undefined;
  const dir = asString(input.workdir) ?? asString(input.Cwd) ?? asString(input.cwd);
  return dir && path.isAbsolute(dir) ? dir : undefined;
}

function readState(stateFile: string): SessionState {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (isRecord(parsed) && isRecord(parsed.repos)) {
      const repos: Record<string, RepoState> = {};
      for (const [key, value] of Object.entries(parsed.repos)) {
        if (!isRecord(value)) continue;
        const branch = asString(value.branch);
        const lastSeenSha = asString(value.lastSeenSha);
        if (!branch || !lastSeenSha) continue;
        let preTool: PreToolSnapshot | undefined;
        if (isRecord(value.preTool)) {
          const mainSha = asString(value.preTool.mainSha);
          if (mainSha) {
            preTool = {
              mainSha,
              headSha: asString(value.preTool.headSha),
              toolGitDir: asString(value.preTool.toolGitDir),
              command: asString(value.preTool.command),
              isLinkedWorktree: value.preTool.isLinkedWorktree === true,
              atMs: typeof value.preTool.atMs === "number" ? value.preTool.atMs : 0,
            };
          }
        }
        let pendingRange: PendingRange | undefined;
        if (isRecord(value.pendingRange)) {
          const fromSha = asString(value.pendingRange.fromSha);
          const toSha = asString(value.pendingRange.toSha);
          if (fromSha && toSha) {
            pendingRange = { fromSha, toSha };
          }
        }
        repos[key] = { branch, lastSeenSha, preTool, pendingRange, worktreeRoot: asString(value.worktreeRoot) };
      }
      return { repos };
    }
  } catch {
    // Missing or corrupt state starts fresh.
  }
  return { repos: {} };
}

function isPollToolEvent(event: Record<string, unknown>): boolean {
  const toolName = asString(event.tool_name) ?? "";
  return /(^|[._])(write_stdin|wait)$/.test(toolName);
}

function emitNotification(message: string, eventName: string, isAntigravity: boolean): void {
  if (isAntigravity) {
    writeJson({ injectSteps: [{ systemMessage: { systemMessage: message } }] });
  } else {
    writeJson(additionalContext(message, eventName));
  }
}

function parseArgs(): { isAntigravity: boolean; eventOverride?: string; client?: string } {
  const args = programArgs();
  let isAntigravity = false;
  let eventOverride: string | undefined;
  let client: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--antigravity") {
      isAntigravity = true;
    } else if (arg === "--event" && i + 1 < args.length) {
      eventOverride = args[i + 1];
      i += 1;
    } else if (arg === "--client" && i + 1 < args.length) {
      client = args[i + 1];
      i += 1;
    }
  }
  if (!client && isAntigravity) {
    client = "agy";
  }
  return { isAntigravity, eventOverride, client };
}

function branchChange(
  event: Record<string, unknown>, eventName: string, cwd: string,
  isAntigravity: boolean, client?: string,
): string | null {
  const identity = resolveSessionIdentity(event, isAntigravity);
  if (!identity) return null;
  const repo = resolveGitRepo(cwd);
  if (!repo) return null;

  const mainRef = resolveMainBranch(repo.commonDir);
  if (!mainRef) return null;

  const repoRoot = repo.isLinkedWorktree ? path.dirname(repo.commonDir) : repo.worktreeRoot;

  const root = stateRootDir();
  const sessionsRoot = path.join(root, "sessions");
  if (eventName === "SessionStart") {
    pruneOldEntries(sessionsRoot, { directories: true, files: false });
  }

  const sessionDir = path.join(sessionsRoot, digest(identity.stateKey));
  let notification: string | null = null;
  let selfFromSha = "";
  let selfToSha = "";

  try {
    withLockedDir(sessionDir, (lockedDir) => {
      const stateFile = path.join(lockedDir, "state.json");
      const state = readState(stateFile);
      const existing = state.repos[repo.commonDir];
      const worktreeRoot = existing?.worktreeRoot ?? repo.worktreeRoot;

      if (eventName === "SessionStart") {
        const source = asString(event.source) ?? "startup";
        if (!existing || source === "startup" || source === "clear") {
          state.repos[repo.commonDir] = {
            branch: mainRef.branch,
            lastSeenSha: mainRef.sha,
          };
          writeJsonFile(stateFile, state);
          return;
        }
        delete existing.preTool;
        const pending = existing.pendingRange;
        delete existing.pendingRange;
        const fromSha = pending ? pending.fromSha : existing.lastSeenSha;
        const toSha = mainRef.sha !== existing.lastSeenSha ? mainRef.sha : (pending ? pending.toSha : mainRef.sha);
        if (fromSha !== toSha) {
          notification = formatNotification(
            repo.commonDir,
            repoRoot,
            mainRef.branch,
            fromSha,
            toSha,
            worktreeRoot,
          );
          existing.lastSeenSha = mainRef.sha;
          existing.branch = mainRef.branch;
        }
        writeJsonFile(stateFile, state);
        return;
      }

      if (eventName === "PreToolUse") {
        const command = extractCommand(event);
        const toolWorkdir = extractToolWorkdir(event);
        const toolRepo = toolWorkdir ? resolveGitRepo(toolWorkdir) : null;
        const effectiveRepo = toolRepo && toolRepo.commonDir === repo.commonDir ? toolRepo : repo;
        const headSha = readHeadSha(effectiveRepo.gitDir, repo.commonDir);
        const repoState: RepoState = existing ?? {
          branch: mainRef.branch,
          lastSeenSha: mainRef.sha,
        };

        // Preserve an active preTool snapshot when polling a yielded command (write_stdin/wait).
        if (repoState.preTool && isPollToolEvent(event)) {
          repoState.branch = mainRef.branch;
          state.repos[repo.commonDir] = repoState;
          writeJsonFile(stateFile, state);
          return;
        }

        if (repoState.preTool) {
          const prev = repoState.preTool;
          const prevHeadSha = readHeadSha(prev.toolGitDir ?? repo.gitDir, repo.commonDir);
          if (
            mainRef.sha !== prev.mainSha &&
            prev.mainSha === repoState.lastSeenSha &&
            isSelfAuthoredChange(repo.commonDir, mainRef.branch, prev, mainRef.sha, prevHeadSha)
          ) {
            selfFromSha = prev.mainSha;
            selfToSha = mainRef.sha;
            repoState.lastSeenSha = mainRef.sha;
          }
        }

        repoState.branch = mainRef.branch;
        repoState.worktreeRoot = effectiveRepo.worktreeRoot;
        repoState.preTool = {
          mainSha: mainRef.sha,
          headSha: headSha ?? undefined,
          toolGitDir: effectiveRepo.gitDir,
          command,
          isLinkedWorktree: effectiveRepo.isLinkedWorktree,
          atMs: Date.now(),
        };
        state.repos[repo.commonDir] = repoState;
        writeJsonFile(stateFile, state);
        return;
      }

      if (isAntigravity && eventName === "PreInvocation") {
        if (!existing) {
          state.repos[repo.commonDir] = {
            branch: mainRef.branch,
            lastSeenSha: mainRef.sha,
          };
          writeJsonFile(stateFile, state);
          return;
        }
        const pending = existing.pendingRange;
        delete existing.pendingRange;
        const notices: string[] = [];
        if (pending && pending.fromSha !== pending.toSha) {
          notices.push(
            formatNotification(repo.commonDir, repoRoot, mainRef.branch, pending.fromSha, pending.toSha, worktreeRoot),
          );
        }
        if (mainRef.sha !== existing.lastSeenSha) {
          notices.push(
            formatNotification(repo.commonDir, repoRoot, mainRef.branch, existing.lastSeenSha, mainRef.sha, worktreeRoot),
          );
          existing.lastSeenSha = mainRef.sha;
        }
        if (notices.length > 0) {
          notification = notices.join("\n\n");
          writeJsonFile(stateFile, state);
        } else if (pending) {
          writeJsonFile(stateFile, state);
        }
        return;
      }

      // PostToolUse or PostToolUseFailure
      if (!existing) {
        state.repos[repo.commonDir] = {
          branch: mainRef.branch,
          lastSeenSha: mainRef.sha,
        };
        writeJsonFile(stateFile, state);
        return;
      }

      const preTool = existing.preTool;
      const commandStillLive = eventName === "PostToolUse" && hasLiveCommandSession(event.tool_response);
      if (!commandStillLive) {
        delete existing.preTool;
      }
      existing.branch = mainRef.branch;

      if (mainRef.sha === existing.lastSeenSha) {
        if (preTool && !commandStillLive) {
          writeJsonFile(stateFile, state);
        }
        return;
      }

      if (preTool) {
        if (mainRef.sha !== preTool.mainSha) {
          const postHeadSha = readHeadSha(preTool.toolGitDir ?? repo.gitDir, repo.commonDir);
          if (isSelfAuthoredChange(repo.commonDir, mainRef.branch, preTool, mainRef.sha, postHeadSha)) {
            selfFromSha = preTool.mainSha;
            selfToSha = mainRef.sha;
            delete existing.preTool;
            if (preTool.mainSha !== existing.lastSeenSha) {
              if (isAntigravity) {
                existing.pendingRange = {
                  fromSha: existing.pendingRange?.fromSha ?? existing.lastSeenSha,
                  toSha: preTool.mainSha,
                };
              } else {
                notification = formatNotification(
                  repo.commonDir,
                  repoRoot,
                  mainRef.branch,
                  existing.lastSeenSha,
                  preTool.mainSha,
                  worktreeRoot,
                );
              }
            }
            existing.lastSeenSha = mainRef.sha;
            writeJsonFile(stateFile, state);
            return;
          }
        }
      }

      if (isAntigravity) {
        // Antigravity PostToolUse does not accept additionalContext; defer the external
        // range to PreInvocation, excluding subsequent self-authored landings.
        existing.pendingRange = {
          fromSha: existing.pendingRange?.fromSha ?? existing.lastSeenSha,
          toSha: mainRef.sha,
        };
        existing.lastSeenSha = mainRef.sha;
        writeJsonFile(stateFile, state);
        return;
      }

      notification = formatNotification(
        repo.commonDir,
        repoRoot,
        mainRef.branch,
        existing.lastSeenSha,
        mainRef.sha,
        worktreeRoot,
      );
      existing.lastSeenSha = mainRef.sha;
      writeJsonFile(stateFile, state);
    });
  } catch {
    return null;
  }

  if (selfFromSha && selfToSha) {
    recordSelfLanding(
      repo.commonDir,
      selfFromSha,
      selfToSha,
      identity.rawSessionId,
      client,
    );
  }

  return notification;
}

function main(): number {
  if (handleVersion(VERSION)) return 0;
  const event = readEvent();
  if (!isRecord(event)) return 0;
  const { isAntigravity, eventOverride, client } = parseArgs();
  const eventName = eventOverride ?? asString(event.hook_event_name) ?? "PostToolUse";
  if (eventName === "Stop") return 0;
  const cwd = resolveEventCwd(event, isAntigravity);
  const messages: string[] = [];
  try {
    const branch = branchChange(event, eventName, cwd, isAntigravity, client);
    if (branch) messages.push(branch);
  } catch {
    // A missing checkout must not suppress host warnings.
  }

  // Antigravity can inject context before model calls, not after tools.
  if (eventName === "SessionStart" || (isAntigravity ? eventName === "PreInvocation"
    : eventName === "PostToolUse" || eventName === "PostToolUseFailure")) {
    try {
      const root = path.join(xdgStateHome(), "tmp-storage-warn");
      const warning = resourceWarning(event, eventName, cwd, root);
      if (warning) messages.push(warning);
    } catch {
      // Resource monitoring is advisory. Preserve any branch update.
    }
  }
  if (messages.length) emitNotification(messages.join("\n"), eventName, isAntigravity);
  return 0;
}

runMain("environment_watch", main);
