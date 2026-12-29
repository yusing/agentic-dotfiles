import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { additionalContext } from "./lib/hook_response.ts";
import { asString, handleVersion, isRecord, programArgs, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { withLockedDir } from "./lib/locked_state.ts";
import { digest, eventSessionId, pruneOldEntries } from "./lib/session_scope.ts";

export const VERSION = "1.0.0";

const SHA_RE = /^[0-9a-f]{40,64}$/i;
const MAX_COMMITS_SHOWN = 5;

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
  command?: string;
  isLinkedWorktree: boolean;
  atMs: number;
};

type RepoState = {
  branch: string;
  lastSeenSha: string;
  preTool?: PreToolSnapshot;
};

type SessionState = {
  repos: Record<string, RepoState>;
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

  const packedPath = path.join(commonDir, "packed-refs");
  try {
    const packed = fs.readFileSync(packedPath, "utf8");
    const suffix = ` ${refName}`;
    for (const line of packed.split(/\r?\n/)) {
      if (line.length === 0 || line.startsWith("#") || line.startsWith("^")) continue;
      if (line.endsWith(suffix)) {
        const sha = line.slice(0, line.length - suffix.length).trim();
        if (SHA_RE.test(sha)) {
          return sha.toLowerCase();
        }
      }
    }
  } catch {
    // No packed-refs.
  }
  return null;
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
    if (quote === "'") {
      if (ch === "'") {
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
    if (ch === "'" || ch === '"') {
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
): boolean {
  if (!command || !/\bgit\b/.test(command)) {
    return false;
  }

  const tokens = tokenizeSimple(command);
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

    // Collect tokens for this git invocation until next command separator.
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
      // Only a refspec with ":" (e.g. git fetch . HEAD:main) updates a local branch.
      if (subArgs.some((a) => !a.startsWith("-") && a.includes(":"))) {
        return true;
      }
      continue;
    }
    if (subcommand === "push") {
      // Pushing to "." or a local path can update local refs.
      if (subArgs.some((a) => a === "." || a.startsWith("/") || a.startsWith("./") || a.startsWith("../"))) {
        return true;
      }
      continue;
    }
    if (WORKTREE_LOCAL_MUTATORS.has(subcommand)) {
      if (isLinkedWorktree) {
        // From a linked worktree, worktree-local mutators only affect main if directed elsewhere.
        if (sawCd || (hasExplicitDir && !isWorktreePathHint(explicitDirTarget))) {
          return true;
        }
      } else {
        // From the main worktree, worktree-local mutators affect main unless explicitly directed to a worktree.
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
  // 1. If in a linked worktree, check whether main moved forward onto our worktree's own commits.
  if (preTool.isLinkedWorktree && !isAncestor(commonDir, postMainSha, preTool.mainSha)) {
    if (preTool.headSha && isAncestor(commonDir, postMainSha, preTool.headSha)) {
      return true;
    }
    if (postHeadSha && isAncestor(commonDir, postMainSha, postHeadSha)) {
      return true;
    }
    // 2. Worktree branch's unique commits were merged into main (e.g. --no-ff merge commit).
    if (
      preTool.headSha &&
      preTool.headSha !== preTool.mainSha &&
      !isAncestor(commonDir, preTool.headSha, preTool.mainSha) &&
      isAncestor(commonDir, preTool.headSha, postMainSha)
    ) {
      return true;
    }
  }

  // 3. The tool's shell command invoked a git command capable of mutating main.
  if (preTool.command && commandCanMutateMain(preTool.command, preTool.isLinkedWorktree, mainBranch)) {
    return true;
  }

  return false;
}

function formatNotification(
  commonDir: string,
  branch: string,
  oldSha: string,
  newSha: string,
): string {
  const oldShort = oldSha.slice(0, 7);
  const newShort = newSha.slice(0, 7);

  const ff = isAncestor(commonDir, oldSha, newSha);
  const countRes = runCommand(
    ["git", "--git-dir", commonDir, "rev-list", "--count", `${oldSha}..${newSha}`],
  );
  const totalCount = countRes.status === 0 ? Number(countRes.stdout.trim()) : NaN;
  const hasCount = Number.isFinite(totalCount) && totalCount > 0;

  const logRes = runCommand(
    [
      "git",
      "--git-dir",
      commonDir,
      "log",
      "--oneline",
      "--no-decorate",
      "-n",
      String(MAX_COMMITS_SHOWN),
      `${oldSha}..${newSha}`,
    ],
  );
  const commitLines = logRes.status === 0
    ? logRes.stdout.trim().split(/\r?\n/).filter((line) => line.length > 0)
    : [];

  if (ff && hasCount) {
    const noun = totalCount === 1 ? "commit" : "commits";
    const lines: string[] = [
      `Notice: '${branch}' has landed ${totalCount} new ${noun} while you were working (${oldShort}..${newShort}):`,
    ];
    for (const line of commitLines) {
      lines.push(`- ${line}`);
    }
    if (totalCount > commitLines.length && commitLines.length > 0) {
      lines.push(`- ... and ${totalCount - commitLines.length} more`);
    }
    lines.push(`Consider rebasing onto '${branch}' if your worktree changes overlap.`);
    return lines.join("\n");
  }

  if (!ff && hasCount) {
    const noun = totalCount === 1 ? "commit" : "commits";
    const lines: string[] = [
      `Notice: '${branch}' was updated (non-fast-forward: ${oldShort} -> ${newShort}; ${totalCount} new ${noun}):`,
    ];
    for (const line of commitLines) {
      lines.push(`- ${line}`);
    }
    if (totalCount > commitLines.length && commitLines.length > 0) {
      lines.push(`- ... and ${totalCount - commitLines.length} more`);
    }
    lines.push(`Consider rebasing onto '${branch}' if your worktree changes overlap.`);
    return lines.join("\n");
  }

  return `Notice: '${branch}' moved from ${oldShort} to ${newShort} while you were working.`;
}

function stateRootDir(): string {
  const stateHome = process.env.XDG_STATE_HOME
    || path.join(process.env.HOME || os.homedir(), ".local", "state");
  return path.join(stateHome, "main-branch-watch");
}

function resolveSessionId(event: Record<string, unknown>, isAntigravity: boolean): string | undefined {
  const std = eventSessionId(event);
  if (std) return std;
  if (isAntigravity) {
    const conv = asString(event.conversationId) ?? asString(event.conversation_id);
    if (conv && conv.length > 0) return `agy:${conv}`;
  }
  return undefined;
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

function extractCommand(event: Record<string, unknown>): string {
  const input = event.tool_input;
  if (!isRecord(input)) return "";
  return (
    asString(input.command) ??
    asString(input.cmd) ??
    asString(input.code) ??
    asString(input.CommandLine) ??
    ""
  );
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
              command: asString(value.preTool.command),
              isLinkedWorktree: value.preTool.isLinkedWorktree === true,
              atMs: typeof value.preTool.atMs === "number" ? value.preTool.atMs : 0,
            };
          }
        }
        repos[key] = { branch, lastSeenSha, preTool };
      }
      return { repos };
    }
  } catch {
    // Missing or corrupt state starts fresh.
  }
  return { repos: {} };
}

function writeState(stateFile: string, state: SessionState): void {
  try {
    const tmp = `${stateFile}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, stateFile);
  } catch {
    // Best-effort state persistence.
  }
}

function emitNotification(message: string, eventName: string, isAntigravity: boolean): void {
  if (isAntigravity) {
    writeJson({ injectSteps: [{ systemMessage: { systemMessage: message } }] });
  } else {
    writeJson(additionalContext(message, eventName));
  }
}

function parseArgs(): { isAntigravity: boolean; eventOverride?: string } {
  const args = programArgs();
  let isAntigravity = false;
  let eventOverride: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--antigravity") {
      isAntigravity = true;
    } else if (arg === "--event" && i + 1 < args.length) {
      eventOverride = args[i + 1];
      i += 1;
    }
  }
  return { isAntigravity, eventOverride };
}

function main(): number {
  if (handleVersion(VERSION)) return 0;
  const { isAntigravity, eventOverride } = parseArgs();
  const event = readEvent();
  if (!isRecord(event)) return 0;

  const sessionId = resolveSessionId(event, isAntigravity);
  if (!sessionId) return 0;

  const eventName = eventOverride ?? asString(event.hook_event_name) ?? "PostToolUse";
  const cwd = resolveEventCwd(event, isAntigravity);
  const repo = resolveGitRepo(cwd);
  if (!repo) return 0;

  const mainRef = resolveMainBranch(repo.commonDir);
  if (!mainRef) return 0;

  const root = stateRootDir();
  if (eventName === "SessionStart") {
    pruneOldEntries(root, { directories: true, files: false });
  }

  const sessionDir = path.join(root, digest(sessionId));
  let notification: string | null = null;

  try {
    withLockedDir(sessionDir, (lockedDir) => {
      const stateFile = path.join(lockedDir, "state.json");
      const state = readState(stateFile);
      const existing = state.repos[repo.commonDir];

      if (eventName === "SessionStart") {
        const source = asString(event.source) ?? "startup";
        if (!existing || source === "startup" || source === "clear") {
          state.repos[repo.commonDir] = {
            branch: mainRef.branch,
            lastSeenSha: mainRef.sha,
          };
          writeState(stateFile, state);
          return;
        }
        // resume or compact: notify if main moved while paused.
        delete existing.preTool;
        if (existing.lastSeenSha !== mainRef.sha) {
          notification = formatNotification(repo.commonDir, mainRef.branch, existing.lastSeenSha, mainRef.sha);
          existing.lastSeenSha = mainRef.sha;
          existing.branch = mainRef.branch;
        }
        writeState(stateFile, state);
        return;
      }

      if (eventName === "PreToolUse") {
        const headSha = readHeadSha(repo.gitDir, repo.commonDir);
        const command = extractCommand(event);
        const repoState: RepoState = existing ?? {
          branch: mainRef.branch,
          lastSeenSha: mainRef.sha,
        };

        // Reconcile any unclosed previous PreToolUse (e.g. a failed command where PostToolUse did not fire).
        if (repoState.preTool) {
          const prev = repoState.preTool;
          if (
            mainRef.sha !== prev.mainSha &&
            prev.mainSha === repoState.lastSeenSha &&
            isSelfAuthoredChange(repo.commonDir, mainRef.branch, prev, mainRef.sha, headSha)
          ) {
            repoState.lastSeenSha = mainRef.sha;
          }
        }

        repoState.branch = mainRef.branch;
        repoState.preTool = {
          mainSha: mainRef.sha,
          headSha: headSha ?? undefined,
          command,
          isLinkedWorktree: repo.isLinkedWorktree,
          atMs: Date.now(),
        };
        state.repos[repo.commonDir] = repoState;
        writeState(stateFile, state);
        return;
      }

      // PostToolUse or PostToolUseFailure
      if (!existing) {
        state.repos[repo.commonDir] = {
          branch: mainRef.branch,
          lastSeenSha: mainRef.sha,
        };
        writeState(stateFile, state);
        return;
      }

      const preTool = existing.preTool;
      delete existing.preTool;
      existing.branch = mainRef.branch;

      if (mainRef.sha === existing.lastSeenSha) {
        if (preTool) {
          writeState(stateFile, state);
        }
        return;
      }

      if (preTool) {
        if (mainRef.sha !== preTool.mainSha) {
          const postHeadSha = readHeadSha(repo.gitDir, repo.commonDir);
          if (isSelfAuthoredChange(repo.commonDir, mainRef.branch, preTool, mainRef.sha, postHeadSha)) {
            if (preTool.mainSha !== existing.lastSeenSha) {
              // External change happened before this tool; tool itself then updated main.
              notification = formatNotification(repo.commonDir, mainRef.branch, existing.lastSeenSha, preTool.mainSha);
            }
            existing.lastSeenSha = mainRef.sha;
            writeState(stateFile, state);
            return;
          }
        }
      }

      notification = formatNotification(repo.commonDir, mainRef.branch, existing.lastSeenSha, mainRef.sha);
      existing.lastSeenSha = mainRef.sha;
      writeState(stateFile, state);
    });
  } catch {
    return 0;
  }

  if (notification) {
    emitNotification(notification, eventName, isAntigravity);
  }
  return 0;
}

runMain("main_branch_watch", main);
