import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { asString, at, handleVersion, isRecord, programArgs, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { withLockedDir } from "./lib/locked_state.ts";
import { digest, eventSessionId, pruneOldEntries } from "./lib/session_scope.ts";

export const VERSION = "1.2.0";

const BASELINE_SCHEMA_VERSION = 1;
const MAX_REPORTED_PER_CATEGORY = 25;

type Span = {
  startLine?: number;
  endLine?: number;
};

type DeadFinding = {
  key: string;
  symbol: string;
  kind: string;
  lang: string;
  file: string;
  reason: string;
  confidence: string;
  span: Span;
};

type SimilarFinding = {
  key: string;
  score: number;
  matchKind: string;
  symbolA: string;
  fileA: string;
  langA: string;
  spanA: Span;
  symbolB: string;
  fileB: string;
  langB: string;
  spanB: Span;
};

type Snapshot = {
  dead: DeadFinding[];
  similar: SimilarFinding[];
  deadKeys: string[];
  similarKeys: string[];
};

type StoredBaseline = {
  version: number;
  root: string;
  captured_at: string;
  head?: string;
  kagami_version?: string;
  dirty_code?: boolean;
  dead_keys: string[];
  similar_keys: string[];
};

function stateRoot(): string {
  const stateHome = process.env.XDG_STATE_HOME || path.join(process.env.HOME || os.homedir(), ".local", "state");
  return path.join(stateHome, "kagami-gate");
}

function baselineFile(rootDir: string, sessionId: string, repoRoot: string): string {
  return path.join(rootDir, digest(sessionId, repoRoot) + ".json");
}

function resolveGitRoot(cwd: string): string | undefined {
  const git = runCommand(["git", "rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd });
  if (git.status !== 0) {
    return undefined;
  }
  const toplevel = git.stdout.trim();
  if (toplevel.length === 0) {
    return undefined;
  }
  try {
    return fs.realpathSync(toplevel);
  } catch {
    return toplevel;
  }
}

function resolveGitHead(repoRoot: string): string {
  const git = runCommand(["git", "rev-parse", "--verify", "HEAD"], { cwd: repoRoot });
  if (git.error !== undefined || git.status !== 0) {
    return "";
  }
  return git.stdout.trim();
}

function normalizeRepoPath(filePath: string): string {
  let normalized = filePath.replace(/\\/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function isCodeFilePath(filePath: string): boolean {
  const normalized = normalizeRepoPath(filePath);
  const base = path.basename(normalized);
  if (
    base === "Makefile" ||
    base === "Justfile" ||
    base === "justfile" ||
    base === "Dockerfile" ||
    base === "Taskfile.yml" ||
    base === "Taskfile.yaml"
  ) {
    return true;
  }
  const ext = path.extname(base).toLowerCase();
  return (
    ext === ".rs" ||
    ext === ".go" ||
    ext === ".ts" ||
    ext === ".tsx" ||
    ext === ".mts" ||
    ext === ".cts" ||
    ext === ".js" ||
    ext === ".jsx" ||
    ext === ".mjs" ||
    ext === ".cjs" ||
    ext === ".py" ||
    ext === ".pyi" ||
    ext === ".java" ||
    ext === ".kt" ||
    ext === ".kts" ||
    ext === ".c" ||
    ext === ".cc" ||
    ext === ".cpp" ||
    ext === ".cxx" ||
    ext === ".h" ||
    ext === ".hh" ||
    ext === ".hpp" ||
    ext === ".hxx" ||
    ext === ".cs" ||
    ext === ".rb" ||
    ext === ".php" ||
    ext === ".swift" ||
    ext === ".scala" ||
    ext === ".lua" ||
    ext === ".zig" ||
    ext === ".ex" ||
    ext === ".exs" ||
    ext === ".sh" ||
    ext === ".bash" ||
    ext === ".zsh" ||
    ext === ".sql" ||
    ext === ".proto" ||
    ext === ".graphql" ||
    ext === ".gql" ||
    ext === ".vue" ||
    ext === ".svelte" ||
    ext === ".astro" ||
    ext === ".html" ||
    ext === ".css" ||
    ext === ".scss"
  );
}

function collectTouchedFiles(repoRoot: string, previousHead: string, currentHead: string): Record<string, boolean> {
  const touched: Record<string, boolean> = {};
  const status = runCommand(["git", "status", "--porcelain=v1", "-z"], { cwd: repoRoot });
  if (status.error === undefined && status.status === 0) {
    const entries = status.stdout.split("\0");
    for (let index = 0; index < entries.length; index += 1) {
      const entry = at(entries, index) ?? "";
      if (entry.length <= 3) {
        continue;
      }
      const code = entry.slice(0, 2);
      const filePath = normalizeRepoPath(entry.slice(3));
      if (filePath.length > 0) {
        touched[filePath] = true;
      }
      if (code.indexOf("R") >= 0 || code.indexOf("C") >= 0) {
        index += 1;
      }
    }
  }
  if (previousHead.length > 0 && currentHead.length > 0 && previousHead !== currentHead) {
    const diff = runCommand(["git", "diff", "--name-only", "-z", previousHead + ".." + currentHead], {
      cwd: repoRoot,
    });
    if (diff.error === undefined && diff.status === 0) {
      for (const rawPath of diff.stdout.split("\0")) {
        const filePath = normalizeRepoPath(rawPath);
        if (filePath.length > 0) {
          touched[filePath] = true;
        }
      }
    }
  }
  return touched;
}

function hasTouchedCodeFiles(touched: Record<string, boolean>): boolean {
  for (const filePath of Object.keys(touched)) {
    if (isCodeFilePath(filePath)) {
      return true;
    }
  }
  return false;
}

function resolveKagamiBin(): string | undefined {
  const envBin = process.env.KAGAMI_BIN;
  if (envBin !== undefined && envBin.trim().length > 0) {
    return envBin.trim();
  }
  const probe = runCommand(["kagami", "--version"]);
  if (probe.error === undefined && probe.status === 0) {
    return "kagami";
  }
  const home = process.env.HOME || os.homedir();
  const candidates = [
    path.join(home, ".local", "bin", "kagami"),
    path.join(home, ".cargo", "bin", "kagami"),
    path.join(home, ".local", "share", "mise", "shims", "kagami"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function resolveKagamiVersion(kagamiBin: string): string {
  const versionRes = runCommand([kagamiBin, "--version"]);
  if (versionRes.error !== undefined || versionRes.status !== 0) {
    return "";
  }
  return versionRes.stdout.trim();
}

function parseSpan(value: unknown): Span {
  if (!isRecord(value)) {
    return {};
  }
  const startLine = typeof value.start_line === "number" ? value.start_line : undefined;
  const endLine = typeof value.end_line === "number" ? value.end_line : undefined;
  return { startLine, endLine };
}

function formatLocation(file: string, span: Span): string {
  if (span.startLine !== undefined && span.endLine !== undefined) {
    if (span.startLine === span.endLine) {
      return file + ":" + String(span.startLine);
    }
    return file + ":" + String(span.startLine) + "-" + String(span.endLine);
  }
  if (span.startLine !== undefined) {
    return file + ":" + String(span.startLine);
  }
  return file;
}

function deadKey(file: string, lang: string, kind: string, symbol: string): string {
  return file + "\0" + lang + "\0" + kind + "\0" + symbol;
}

function similarKey(
  fileA: string,
  langA: string,
  symbolA: string,
  fileB: string,
  langB: string,
  symbolB: string,
): string {
  const a = fileA + "\0" + langA + "\0" + symbolA;
  const b = fileB + "\0" + langB + "\0" + symbolB;
  return a <= b ? a + "\0\0" + b : b + "\0\0" + a;
}

function uniqueKeys(keys: string[]): string[] {
  const seen: Record<string, boolean> = {};
  const result: string[] = [];
  for (const key of keys) {
    if (!seen[key]) {
      seen[key] = true;
      result.push(key);
    }
  }
  result.sort();
  return result;
}

function parseDeadOutput(raw: string): DeadFinding[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.symbols)) {
    return undefined;
  }
  const findings: DeadFinding[] = [];
  for (const item of parsed.symbols) {
    if (!isRecord(item)) {
      continue;
    }
    const symbol = asString(item.symbol) ?? "";
    const kind = asString(item.kind) ?? "";
    const lang = asString(item.lang) ?? "";
    const file = asString(item.file) ?? "";
    const reason = asString(item.reason) ?? "";
    const confidence = asString(item.confidence) ?? "";
    if (symbol.length === 0 || file.length === 0) {
      continue;
    }
    findings.push({
      key: deadKey(file, lang, kind, symbol),
      symbol,
      kind,
      lang,
      file,
      reason,
      confidence,
      span: parseSpan(item.span),
    });
  }
  return findings;
}

function parseSimilarOutput(raw: string): SimilarFinding[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const findings: SimilarFinding[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) {
      continue;
    }
    const symbolA = asString(item.symbol_a) ?? "";
    const fileA = asString(item.file_a) ?? "";
    const langA = asString(item.lang_a) ?? "";
    const symbolB = asString(item.symbol_b) ?? "";
    const fileB = asString(item.file_b) ?? "";
    const langB = asString(item.lang_b) ?? "";
    const score = typeof item.score === "number" ? item.score : 0;
    const matchKind = asString(item.match_kind) ?? "";
    if (symbolA.length === 0 || fileA.length === 0 || symbolB.length === 0 || fileB.length === 0) {
      continue;
    }
    findings.push({
      key: similarKey(fileA, langA, symbolA, fileB, langB, symbolB),
      score,
      matchKind,
      symbolA,
      fileA,
      langA,
      spanA: parseSpan(item.span_a),
      symbolB,
      fileB,
      langB,
      spanB: parseSpan(item.span_b),
    });
  }
  return findings;
}

function captureSnapshot(kagamiBin: string, repoRoot: string): Snapshot | undefined {
  const deadRes = runCommand([kagamiBin, "dead", "--root", repoRoot, "--format", "json", "--limit", "0"], {
    cwd: repoRoot,
  });
  if (deadRes.error !== undefined || deadRes.status !== 0) {
    return undefined;
  }
  const dead = parseDeadOutput(deadRes.stdout);
  if (dead === undefined) {
    return undefined;
  }

  const similarRes = runCommand([kagamiBin, "similar", "--root", repoRoot, "--format", "json", "--limit", "0"], {
    cwd: repoRoot,
  });
  if (similarRes.error !== undefined || similarRes.status !== 0) {
    return undefined;
  }
  const similar = parseSimilarOutput(similarRes.stdout);
  if (similar === undefined) {
    return undefined;
  }

  return {
    dead,
    similar,
    deadKeys: uniqueKeys(dead.map((item) => item.key)),
    similarKeys: uniqueKeys(similar.map((item) => item.key)),
  };
}

function readBaseline(filePath: string): StoredBaseline | undefined {
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return undefined;
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== BASELINE_SCHEMA_VERSION ||
    !Array.isArray(parsed.dead_keys) ||
    !Array.isArray(parsed.similar_keys)
  ) {
    return undefined;
  }
  const deadKeys: string[] = [];
  for (const key of parsed.dead_keys) {
    if (typeof key === "string") {
      deadKeys.push(key);
    }
  }
  const similarKeys: string[] = [];
  for (const key of parsed.similar_keys) {
    if (typeof key === "string") {
      similarKeys.push(key);
    }
  }
  return {
    version: BASELINE_SCHEMA_VERSION,
    root: asString(parsed.root) ?? "",
    captured_at: asString(parsed.captured_at) ?? "",
    head: asString(parsed.head) ?? "",
    kagami_version: asString(parsed.kagami_version) ?? "",
    dirty_code: parsed.dirty_code === true,
    dead_keys: deadKeys,
    similar_keys: similarKeys,
  };
}

function writeBaseline(
  filePath: string,
  repoRoot: string,
  snapshot: Snapshot,
  head: string,
  dirtyCode: boolean,
  kagamiVersion: string,
): void {
  const payload: StoredBaseline = {
    version: BASELINE_SCHEMA_VERSION,
    root: repoRoot,
    captured_at: new Date().toISOString(),
    head,
    kagami_version: kagamiVersion,
    dirty_code: dirtyCode,
    dead_keys: snapshot.deadKeys,
    similar_keys: snapshot.similarKeys,
  };
  const tmpPath = filePath + "." + String(process.pid) + ".tmp";
  fs.writeFileSync(tmpPath, JSON.stringify(payload) + "\n", { mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);
}

function keySet(keys: string[]): Record<string, boolean> {
  const set: Record<string, boolean> = {};
  for (const key of keys) {
    set[key] = true;
  }
  return set;
}

function formatBlockReason(newDead: DeadFinding[], newSimilar: SimilarFinding[]): string {
  const lines: string[] = [
    "Kagami detected new findings since the last baseline (baseline refreshed):",
  ];
  if (newDead.length > 0) {
    lines.push("New dead symbols (" + String(newDead.length) + "):");
    const shown = newDead.slice(0, MAX_REPORTED_PER_CATEGORY);
    for (const item of shown) {
      const loc = formatLocation(item.file, item.span);
      const meta = [item.kind, item.reason, item.confidence].filter((part) => part.length > 0).join(", ");
      lines.push("- " + loc + " `" + item.symbol + "` (" + meta + ")");
    }
    if (newDead.length > shown.length) {
      lines.push("- ... and " + String(newDead.length - shown.length) + " more dead symbols");
    }
  }
  if (newSimilar.length > 0) {
    lines.push("New similar pairs (" + String(newSimilar.length) + "):");
    const shown = newSimilar.slice(0, MAX_REPORTED_PER_CATEGORY);
    for (const item of shown) {
      const locA = formatLocation(item.fileA, item.spanA);
      const locB = formatLocation(item.fileB, item.spanB);
      const score = item.score.toFixed(2);
      const label = item.matchKind.length > 0 ? score + " (" + item.matchKind + ")" : score;
      lines.push("- " + label + ": " + locA + " `" + item.symbolA + "` <-> " + locB + " `" + item.symbolB + "`");
    }
    if (newSimilar.length > shown.length) {
      lines.push("- ... and " + String(newSimilar.length - shown.length) + " more similar pairs");
    }
  }
  lines.push(
    "Fix unintended dead or duplicate code. If these findings are intentional, you may stop again without editing code (the refreshed baseline will yield no new findings).",
  );
  return lines.join("\n");
}

function handleSessionStart(event: Record<string, unknown>, sessionId: string, repoRoot: string): number {
  const source = asString(event.source) ?? "startup";
  const rootDir = stateRoot();
  const filePath = baselineFile(rootDir, sessionId, repoRoot);
  withLockedDir(rootDir, () => {
    pruneOldEntries(rootDir, { directories: false, files: true });
    if ((source === "resume" || source === "compact") && readBaseline(filePath) !== undefined) {
      return;
    }
    const kagamiBin = resolveKagamiBin();
    if (kagamiBin === undefined) {
      return;
    }
    const snapshot = captureSnapshot(kagamiBin, repoRoot);
    if (snapshot === undefined) {
      return;
    }
    writeBaseline(filePath, repoRoot, snapshot, resolveGitHead(repoRoot), false, resolveKagamiVersion(kagamiBin));
  });
  return 0;
}

function handleStop(sessionId: string, repoRoot: string): number {
  const rootDir = stateRoot();
  const filePath = baselineFile(rootDir, sessionId, repoRoot);
  const kagamiBin = resolveKagamiBin();
  if (kagamiBin === undefined) {
    return 0;
  }
  let blockReason: string | undefined;
  const kagamiVersion = resolveKagamiVersion(kagamiBin);
  withLockedDir(rootDir, () => {
    const previous = readBaseline(filePath);
    const versionChanged = previous !== undefined
      && kagamiVersion.length > 0
      && (previous.kagami_version ?? "") !== kagamiVersion;
    const currentHead = resolveGitHead(repoRoot);
    const touched = previous === undefined
      ? undefined
      : collectTouchedFiles(repoRoot, previous.head ?? "", currentHead);
    if (previous !== undefined && touched !== undefined && !hasTouchedCodeFiles(touched)) {
      if (previous.dirty_code === true || currentHead !== (previous.head ?? "") || versionChanged) {
        const refreshed = captureSnapshot(kagamiBin, repoRoot);
        if (refreshed !== undefined) {
          writeBaseline(filePath, repoRoot, refreshed, currentHead, false, kagamiVersion);
        }
      }
      return;
    }
    const current = captureSnapshot(kagamiBin, repoRoot);
    if (current === undefined) {
      return;
    }
    const hadTouchedCode = touched !== undefined && hasTouchedCodeFiles(touched);
    writeBaseline(filePath, repoRoot, current, currentHead, hadTouchedCode, kagamiVersion);
    if (previous === undefined || versionChanged) {
      return;
    }
    const prevDead = keySet(previous.dead_keys);
    const prevSimilar = keySet(previous.similar_keys);
    const seenNewDead: Record<string, boolean> = {};
    const newDead: DeadFinding[] = [];
    for (const item of current.dead) {
      const touchesFile = touched === undefined
        || Boolean(touched[normalizeRepoPath(item.file)]);
      if (touchesFile && !prevDead[item.key] && !seenNewDead[item.key]) {
        seenNewDead[item.key] = true;
        newDead.push(item);
      }
    }
    const seenNewSimilar: Record<string, boolean> = {};
    const newSimilar: SimilarFinding[] = [];
    for (const item of current.similar) {
      const touchesPair = touched === undefined
        || Boolean(touched[normalizeRepoPath(item.fileA)])
        || Boolean(touched[normalizeRepoPath(item.fileB)]);
      if (touchesPair && !prevSimilar[item.key] && !seenNewSimilar[item.key]) {
        seenNewSimilar[item.key] = true;
        newSimilar.push(item);
      }
    }
    if (newDead.length > 0 || newSimilar.length > 0) {
      blockReason = formatBlockReason(newDead, newSimilar);
    }
  });
  if (blockReason !== undefined) {
    writeJson({ decision: "block", reason: blockReason });
  }
  return 0;
}

function parseMode(): string | undefined {
  const args = programArgs();
  let mode = "";
  for (let index = 0; index < args.length; index += 1) {
    const arg = at(args, index) ?? "";
    if (arg === "--mode") {
      const value = at(args, index + 1);
      if (value !== "start" && value !== "stop") {
        process.stderr.write("kagami_gate: --mode must be start or stop\n");
        return undefined;
      }
      mode = value;
      index += 1;
      continue;
    }
    process.stderr.write("kagami_gate: unknown option: " + arg + "\n");
    return undefined;
  }
  return mode;
}

function main(): number {
  if (handleVersion(VERSION)) {
    return 0;
  }
  const modeOverride = parseMode();
  if (modeOverride === undefined) {
    return 2;
  }
  const event = readEvent();
  if (!isRecord(event)) {
    return 0;
  }
  const sessionId = eventSessionId(event);
  const cwd = asString(event.cwd);
  if (sessionId === undefined || cwd === undefined || !path.isAbsolute(cwd)) {
    return 0;
  }
  const repoRoot = resolveGitRoot(cwd);
  if (repoRoot === undefined) {
    return 0;
  }
  const eventName = asString(event.hook_event_name) ?? "";
  const effectiveMode = modeOverride.length > 0
    ? modeOverride
    : (eventName === "SessionStart" ? "start" : (eventName === "Stop" ? "stop" : ""));
  if (effectiveMode === "start") {
    return handleSessionStart(event, sessionId, repoRoot);
  }
  if (effectiveMode === "stop") {
    return handleStop(sessionId, repoRoot);
  }
  return 0;
}

runMain("kagami_gate", main);
