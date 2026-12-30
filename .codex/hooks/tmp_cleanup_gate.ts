import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { asString, handleVersion, isRecord, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { withLockedFile } from "./lib/locked_state.ts";
import { eventSessionId, pruneOldEntries, sessionStateFile } from "./lib/session_scope.ts";

export const VERSION = "1.0.0";

const KIB = 1024;
const MIB = 1024 * 1024;
const GIB = 1024 * 1024 * 1024;
const DEFAULT_FILE_MIN_BYTES = MIB;
const DEFAULT_TOTAL_MIN_BYTES = 20 * MIB;
const MAX_TRACKED_PATHS = 256;
const MAX_RESPONSE_SCAN_CHARS = 65_536;
const TOUCH_GRACE_MS = 1000;
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const PROTECTED_ROOT_PATTERNS: RegExp[] = [
  /^mekugi-session-/,
  /^mekugi-staged-snapshots\./,
  /^mekugi-preview$/,
  /^claude-/,
  /^cc-daemon-/,
  /^cc-socks$/,
  /^codex-daemon-/,
  /^codex-sg-/,
  /^atuin-/,
  /^bun-node-/,
  /^\.bun-/,
  /^agent-test-executables-/,
  /^tmux-/,
  /^ssh-/,
  /^systemd-private-/,
  /^snap-private-tmp$/,
  /^\.(?:X11|ICE|font|XIM|Test)-unix$/,
];

const HARNESS_SESSION_PATTERNS: RegExp[] = [
  /^shell-index$/,
  /^truncated_output$/,
  /^command-.*\.log$/,
  /^\.tmp/,
];

type SessionState = {
  startedAtMs: number;
  tracked: string[];
  lastBlockedKey?: string;
};

type UncleanedEntry = {
  entryPath: string;
  kind: "dir" | "file";
  bytes: number;
};

function currentUid(): number | null {
  try {
    if (typeof process.getuid === "function") {
      return process.getuid();
    }
  } catch {
    // Non-POSIX platform.
  }
  return null;
}

function envMinBytes(envVar: string, fallback: number): number {
  const raw = process.env[envVar];
  if (raw !== undefined && raw.length > 0) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return fallback;
}

function primaryTmpDir(): string {
  const override = process.env.TMP_CLEANUP_GATE_DIR;
  if (override && override.length > 0) return path.resolve(override);
  const envTmp = process.env.TMPDIR;
  if (envTmp && envTmp.length > 0) return path.resolve(envTmp);
  return "/tmp";
}

function watchedTmpRoots(): string[] {
  const override = process.env.TMP_CLEANUP_GATE_DIR;
  const rawRoots = override && override.length > 0
    ? [override]
    : [primaryTmpDir(), "/tmp", "/dev/shm"];
  const roots: string[] = [];
  const addRoot = (candidate: string): void => {
    const resolved = path.resolve(candidate);
    if (!roots.includes(resolved)) roots.push(resolved);
    try {
      const real = fs.realpathSync(resolved);
      if (!roots.includes(real)) roots.push(real);
    } catch {
      // Directory may not exist on this platform.
    }
  };
  for (const r of rawRoots) {
    if (r && r.length > 0) addRoot(r);
  }
  // Longest prefixes first so more specific roots match before parents.
  roots.sort((a, b) => b.length - a.length);
  return roots;
}

function resolveSessionTmpDir(event: Record<string, unknown>, tmpDir: string): string | undefined {
  const envDir = process.env.SESSION_TMP;
  if (envDir && envDir.length > 0) return path.resolve(envDir);
  const sessionId = eventSessionId(event);
  if (sessionId && SAFE_SESSION_ID.test(sessionId)) {
    return path.join(tmpDir, "mekugi-session-" + sessionId);
  }
  return undefined;
}

function stateRootDir(): string {
  const stateHome = process.env.XDG_STATE_HOME
    || path.join(process.env.HOME || os.homedir(), ".local", "state");
  return path.join(stateHome, "tmp-cleanup-gate");
}

function isProtectedRootEntry(name: string): boolean {
  for (const pattern of PROTECTED_ROOT_PATTERNS) {
    if (pattern.test(name)) return true;
  }
  return false;
}

function isHarnessSessionEntry(name: string): boolean {
  for (const pattern of HARNESS_SESSION_PATTERNS) {
    if (pattern.test(name)) return true;
  }
  return false;
}

function readState(file: string, nowMs: number): SessionState {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (isRecord(parsed)) {
      const startedAtMs = typeof parsed.startedAtMs === "number" && Number.isFinite(parsed.startedAtMs)
        ? parsed.startedAtMs
        : nowMs;
      const tracked = Array.isArray(parsed.tracked)
        ? parsed.tracked.filter((item): item is string => typeof item === "string" && item.length > 0)
        : [];
      const lastBlockedKey = asString(parsed.lastBlockedKey);
      return { startedAtMs, tracked, lastBlockedKey };
    }
  } catch {
    // Missing or unreadable state starts fresh.
  }
  return { startedAtMs: nowMs, tracked: [] };
}

function writeState(file: string, state: SessionState): void {
  fs.writeFileSync(file, JSON.stringify(state) + "\n", { mode: 0o600 });
}

function parseMaybeRecord(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Not JSON.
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

function collectStrings(value: unknown, out: string[], budget: { remaining: number }): void {
  if (budget.remaining <= 0 || value === null || value === undefined) return;
  if (typeof value === "string") {
    if (value.length === 0) return;
    const slice = value.length > budget.remaining ? value.slice(0, budget.remaining) : value;
    out.push(slice);
    budget.remaining -= slice.length;
    return;
  }
  if (Array.isArray(value)) {
    const items = value as unknown[];
    for (let i = 0; i < items.length; i += 1) {
      collectStrings(items[i], out, budget);
      if (budget.remaining <= 0) return;
    }
    return;
  }
  if (isRecord(value)) {
    for (const key of ["output", "stdout", "stderr", "text", "content", "result", "message"]) {
      if (key in value) {
        collectStrings(value[key], out, budget);
        if (budget.remaining <= 0) return;
      }
    }
  }
}

function isFileMutationTool(event: Record<string, unknown>): boolean {
  const name = asString(event.tool_name) ?? "";
  return /(^|[._])(Write|Edit|MultiEdit|NotebookEdit|apply_patch|write_file)$/.test(name);
}

function cleanToken(token: string): string {
  return token.replace(/[\s"'\x60<>|;()[\]{},:]+$/g, "").replace(/\.+$/, "");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractCandidatePaths(
  texts: string[],
  roots: string[],
  tmpDir: string,
  sessionTmpDir: string | undefined,
): string[] {
  const found = new Set<string>();
  const rootPatterns = roots.map((r) => escapeRegex(r)).join("|");
  const absRegex = rootPatterns.length > 0
    ? new RegExp("(?:(?:" + rootPatterns + ")/[^\\s\"\'\\x60<>|;()\\[\\]{},]+)", "g")
    : null;
  const varRegex = /\$(?:\{(SESSION_TMP|TMPDIR)\}|(SESSION_TMP|TMPDIR))\/[^\s"'\x60<>|;()[\]{},]+/g;

  for (const text of texts) {
    if (absRegex) {
      absRegex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = absRegex.exec(text)) !== null) {
        const cleaned = cleanToken(match[0]);
        if (cleaned.length > 0) found.add(cleaned);
      }
    }
    varRegex.lastIndex = 0;
    let varMatch: RegExpExecArray | null;
    while ((varMatch = varRegex.exec(text)) !== null) {
      const varName = varMatch[1] || varMatch[2];
      const base = varName === "SESSION_TMP" ? sessionTmpDir : tmpDir;
      if (!base) continue;
      const raw = cleanToken(varMatch[0]);
      const slash = raw.indexOf("/");
      if (slash >= 0) {
        found.add(path.join(base, raw.slice(slash + 1)));
      }
    }
  }
  return Array.from(found);
}

function resolveTrackedTarget(
  candidate: string,
  roots: string[],
  sessionTmpDir: string | undefined,
): string | null {
  const resolved = path.resolve(candidate);
  if (sessionTmpDir) {
    const sessPrefix = sessionTmpDir.endsWith(path.sep) ? sessionTmpDir : sessionTmpDir + path.sep;
    if (resolved === sessionTmpDir) return null;
    if (resolved.startsWith(sessPrefix)) {
      const rel = resolved.slice(sessPrefix.length);
      const first = rel.split(path.sep)[0];
      if (!first || first === "." || first === ".." || isHarnessSessionEntry(first)) return null;
      return path.join(sessionTmpDir, first);
    }
  }
  for (const root of roots) {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (resolved === root) return null;
    if (resolved.startsWith(prefix)) {
      const rel = resolved.slice(prefix.length);
      const first = rel.split(path.sep)[0];
      if (!first || first === "." || first === ".." || isProtectedRootEntry(first)) return null;
      return path.join(root, first);
    }
  }
  return null;
}

function safeLstat(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

function ownedByUser(stat: fs.Stats, uid: number | null): boolean {
  return uid === null || stat.uid === uid;
}

function wasTouchedSince(stat: fs.Stats, cutoffMs: number): boolean {
  return stat.mtimeMs >= cutoffMs || stat.ctimeMs >= cutoffMs;
}

function handlePostToolUse(
  event: Record<string, unknown>,
  stateFile: string,
  roots: string[],
  tmpDir: string,
  sessionTmpDir: string | undefined,
): void {
  const args = extractToolArgs(event);
  const directMutation = isFileMutationTool(event);
  const texts: string[] = [];

  if (args) {
    for (const key of ["file_path", "notebook_path", "path", "workdir", "cwd", "Cwd", "command", "cmd", "code", "CommandLine", "input"]) {
      const value = args[key];
      if (typeof value === "string" && value.length > 0) texts.push(value);
    }
    if (Array.isArray(args.argv)) {
      const rawArgv = args.argv as unknown[];
      const parts: string[] = [];
      for (let i = 0; i < rawArgv.length; i += 1) {
        const item = rawArgv[i];
        if (typeof item === "string") parts.push(item);
      }
      if (parts.length > 0) texts.push(parts.join(" "));
    }
  }

  const budget = { remaining: MAX_RESPONSE_SCAN_CHARS };
  collectStrings(event.tool_response, texts, budget);
  if (texts.length === 0) return;

  const candidates = extractCandidatePaths(texts, roots, tmpDir, sessionTmpDir);
  if (candidates.length === 0) return;

  const uid = currentUid();
  const minBytes = envMinBytes("TMP_CLEANUP_GATE_FILE_MIN_BYTES", DEFAULT_FILE_MIN_BYTES);
  const nowMs = Date.now();

  withLockedFile(stateFile + ".lock", () => {
    const state = readState(stateFile, nowMs);
    const cutoffMs = state.startedAtMs - TOUCH_GRACE_MS;
    const trackedSet = new Set<string>(state.tracked);
    let changed = false;

    for (const candidate of candidates) {
      if (trackedSet.size >= MAX_TRACKED_PATHS) break;
      const target = resolveTrackedTarget(candidate, roots, sessionTmpDir);
      if (!target || trackedSet.has(target)) continue;

      const targetStat = safeLstat(target);
      if (!targetStat || !ownedByUser(targetStat, uid)) continue;
      if (targetStat.isSymbolicLink()) continue;
      if (!targetStat.isDirectory() && !(targetStat.isFile() && (directMutation || targetStat.size >= minBytes))) {
        continue;
      }

      if (!directMutation) {
        const candidateStat = path.resolve(candidate) === target ? targetStat : safeLstat(candidate);
        const touched = wasTouchedSince(targetStat, cutoffMs)
          || (candidateStat !== null && wasTouchedSince(candidateStat, cutoffMs));
        if (!touched) continue;
      }

      trackedSet.add(target);
      changed = true;
    }

    if (changed || !fs.existsSync(stateFile)) {
      state.tracked = Array.from(trackedSet);
      writeState(stateFile, state);
    }
  }, true);
}

function dirSizeBytes(dir: string): number {
  const result = runCommand(["du", "-sk", "--", dir]);
  const kib = Number.parseInt(result.stdout, 10);
  return result.status === 0 && Number.isFinite(kib) ? kib * KIB : 0;
}

function formatBytes(bytes: number): string {
  if (bytes >= GIB) return (bytes / GIB).toFixed(2) + " GiB";
  if (bytes >= MIB) return Math.round(bytes / MIB) + " MiB";
  if (bytes >= KIB) return Math.round(bytes / KIB) + " KiB";
  return bytes + " B";
}

function collectUncleaned(
  tracked: string[],
  sessionTmpDir: string | undefined,
  uid: number | null,
  minBytes: number,
): { uncleaned: UncleanedEntry[]; survivingTracked: string[] } {
  const seen = new Set<string>();
  const uncleaned: UncleanedEntry[] = [];
  const survivingTracked: string[] = [];

  const inspect = (entryPath: string, fromTracked: boolean): void => {
    if (seen.has(entryPath)) {
      if (fromTracked) survivingTracked.push(entryPath);
      return;
    }
    const stat = safeLstat(entryPath);
    if (!stat || !ownedByUser(stat, uid) || stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      seen.add(entryPath);
      if (fromTracked) survivingTracked.push(entryPath);
      uncleaned.push({ entryPath, kind: "dir", bytes: dirSizeBytes(entryPath) });
    } else if (stat.isFile() && stat.size >= minBytes) {
      seen.add(entryPath);
      if (fromTracked) survivingTracked.push(entryPath);
      uncleaned.push({ entryPath, kind: "file", bytes: stat.size });
    }
  };

  for (const entry of tracked) {
    inspect(entry, true);
  }

  if (sessionTmpDir) {
    const sessStat = safeLstat(sessionTmpDir);
    if (sessStat && sessStat.isDirectory() && ownedByUser(sessStat, uid)) {
      try {
        for (const name of fs.readdirSync(sessionTmpDir)) {
          if (isHarnessSessionEntry(name)) continue;
          inspect(path.join(sessionTmpDir, name), false);
        }
      } catch {
        // Ignore transient read errors.
      }
    }
  }

  uncleaned.sort((a, b) => b.bytes - a.bytes || a.entryPath.localeCompare(b.entryPath));
  return { uncleaned, survivingTracked };
}

function formatBlockReason(entries: UncleanedEntry[], total: number): string {
  const lines = [
    "Uncleaned temporary directories/files created or touched in this session (" + formatBytes(total) + " total):",
  ];
  for (const entry of entries) {
    lines.push("- " + entry.entryPath + " (" + entry.kind + ", " + formatBytes(entry.bytes) + ")");
  }
  lines.push("");
  lines.push("Remove these temporary entries before stopping so they do not consume tmpfs/RAM.");
  return lines.join("\n");
}

function handleStop(
  event: Record<string, unknown>,
  stateFile: string,
  sessionTmpDir: string | undefined,
): void {
  const uid = currentUid();
  const minBytes = envMinBytes("TMP_CLEANUP_GATE_FILE_MIN_BYTES", DEFAULT_FILE_MIN_BYTES);
  const minTotalBytes = envMinBytes("TMP_CLEANUP_GATE_TOTAL_MIN_BYTES", DEFAULT_TOTAL_MIN_BYTES);
  const nowMs = Date.now();

  withLockedFile(stateFile + ".lock", () => {
    const state = readState(stateFile, nowMs);
    const { uncleaned, survivingTracked } = collectUncleaned(state.tracked, sessionTmpDir, uid, minBytes);
    state.tracked = survivingTracked;

    let totalBytes = 0;
    for (const entry of uncleaned) totalBytes += entry.bytes;

    if (uncleaned.length === 0 || totalBytes < minTotalBytes) {
      delete state.lastBlockedKey;
      writeState(stateFile, state);
      return;
    }

    const currentKey = uncleaned.map((entry) => entry.entryPath).sort().join("\n");
    const reason = formatBlockReason(uncleaned, totalBytes);
    if (event.stop_hook_active === true && state.lastBlockedKey === currentKey) {
      writeState(stateFile, state);
      writeJson({ systemMessage: reason });
      return;
    }

    state.lastBlockedKey = currentKey;
    writeState(stateFile, state);
    writeJson({ decision: "block", reason });
  }, true);
}

function handleSessionStart(stateFile: string, rootDir: string): void {
  pruneOldEntries(rootDir, { files: true, directories: false });
  const nowMs = Date.now();
  withLockedFile(stateFile + ".lock", () => {
    if (!fs.existsSync(stateFile)) {
      writeState(stateFile, { startedAtMs: nowMs, tracked: [] });
    }
  }, true);
}

function main(): number {
  if (handleVersion(VERSION)) return 0;
  const event = readEvent();
  if (!isRecord(event)) return 0;

  const eventName = asString(event.hook_event_name) ?? "";
  const rootDir = stateRootDir();
  const stateFile = sessionStateFile(event, rootDir, ".json");
  if (!stateFile) return 0;

  const tmpDir = primaryTmpDir();
  const roots = watchedTmpRoots();
  const sessionTmpDir = resolveSessionTmpDir(event, tmpDir);

  try {
    if (eventName === "SessionStart") {
      handleSessionStart(stateFile, rootDir);
    } else if (eventName === "PostToolUse") {
      handlePostToolUse(event, stateFile, roots, tmpDir, sessionTmpDir);
    } else if (eventName === "Stop") {
      handleStop(event, stateFile, sessionTmpDir);
    }
  } catch {
    // Unavailable state or transient filesystem errors must not break the harness.
  }

  return 0;
}

runMain("tmp_cleanup_gate", main);
