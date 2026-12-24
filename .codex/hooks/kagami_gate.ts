import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { asString, at, handleVersion, isRecord, programArgs, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { withLockedDir } from "./lib/locked_state.ts";
import { digest, eventSessionId, pruneOldEntries } from "./lib/session_scope.ts";

export const VERSION = "1.4.0";

const BASELINE_SCHEMA_VERSION = 2;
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
  transcript_offset?: number;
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
    const diff = runCommand(["git", "log", "--first-parent", "--no-merges", "--name-only", "--pretty=format:", "-z", previousHead + ".." + currentHead], {
      cwd: repoRoot,
    });
    if (diff.error === undefined && diff.status === 0) {
      for (const rawPath of diff.stdout.split("\0")) {
        const trimmed = rawPath.replace(/^\n+|\n+$/g, "");
        const filePath = normalizeRepoPath(trimmed);
        if (filePath.length > 0) {
          touched[filePath] = true;
        }
      }
    }
  }
  return touched;
}

function fileByteSize(filePath: string | undefined): number | undefined {
  if (filePath === undefined || filePath.length === 0) {
    return undefined;
  }
  try {
    return fs.statSync(filePath).size;
  } catch {
    return undefined;
  }
}

function toRepoRelativePath(repoRoot: string, rawPath: string): string | undefined {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(repoRoot, trimmed);
  const rel = path.relative(repoRoot, resolved);
  if (rel.length === 0 || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
    return undefined;
  }
  return normalizeRepoPath(rel);
}

function extractPatchPaths(text: string, repoRoot: string, files: Record<string, boolean>): number {
  let count = 0;
  const regex = /^\*\*\* (?:Update|Add|Delete|Move to) File: (.+)$/gm;
  let match = regex.exec(text);
  while (match !== null) {
    const rel = toRepoRelativePath(repoRoot, match[1] ?? "");
    if (rel !== undefined) {
      files[rel] = true;
      count += 1;
    }
    match = regex.exec(text);
  }
  return count;
}

function isReadOnlyShellCommand(cmd: string): boolean {
  const trimmed = cmd.trim();
  if (trimmed.length === 0) {
    return true;
  }
  if (/(^|[^0-9&])>>?\s*[^&]|\btee\b|\bsed\s+-i\b|\bperl\s+-i\b/.test(trimmed)) {
    return false;
  }
  const segments = trimmed.split(/\s*(?:&&|\|\||;|\|)\s*/);
  const readOnlyBins: Record<string, boolean> = {
    rg: true, grep: true, egrep: true, fgrep: true, mcat: true, cat: true, bat: true,
    head: true, tail: true, ls: true, eza: true, find: true, fd: true, tree: true,
    wc: true, file: true, stat: true, which: true, pwd: true, echo: true, printf: true,
    env: true, ps: true, ss: true, df: true, du: true, free: true, uptime: true,
    date: true, uname: true, id: true, whoami: true, hostname: true, true: true,
    kagami: true, kantei: true, plane: true, gh: true, jq: true, yq: true, sort: true,
    uniq: true, cut: true, tr: true, awk: true, nl: true, diff: true, ssh: true,
    curl: true, sqlite3: true, readlink: true, realpath: true, dirname: true, basename: true,
  };
  const readOnlyGitSubs: Record<string, boolean> = {
    status: true, log: true, diff: true, show: true, branch: true, tag: true,
    "rev-parse": true, "ls-files": true, "ls-tree": true, remote: true,
    describe: true, blame: true, "rev-list": true, "merge-base": true, config: true,
  };
  for (const rawSeg of segments) {
    const seg = rawSeg.trim();
    if (seg.length === 0) {
      continue;
    }
    const tokens = seg.split(/\s+/);
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx] ?? "")) {
      idx += 1;
    }
    const bin = path.basename(tokens[idx] ?? "");
    if (bin.length === 0) {
      continue;
    }
    if (bin === "cd") {
      continue;
    }
    if (bin === "sed") {
      if (seg.indexOf(" -n") >= 0 || seg.indexOf(" --quiet") >= 0) {
        continue;
      }
      return false;
    }
    if (bin === "git") {
      let subIdx = idx + 1;
      while (subIdx < tokens.length && (tokens[subIdx] ?? "").startsWith("-")) {
        const flag = tokens[subIdx] ?? "";
        subIdx += (flag === "-C" || flag === "-c" || flag === "--git-dir" || flag === "--work-tree") ? 2 : 1;
      }
      const sub = tokens[subIdx] ?? "";
      if (readOnlyGitSubs[sub] === true) {
        continue;
      }
      return false;
    }
    if (readOnlyBins[bin] !== true) {
      return false;
    }
  }
  return true;
}

type TranscriptActivity = {
  mode: "none" | "files" | "broad";
  files: Record<string, boolean>;
};

function analyzeTranscriptActivity(transcriptPath: string, offset: number, repoRoot: string): TranscriptActivity | undefined {
  let content: string;
  try {
    const raw = fs.readFileSync(transcriptPath);
    const start = offset >= 0 && offset <= raw.length ? offset : 0;
    content = raw.subarray(start).toString("utf8");
  } catch {
    return undefined;
  }
  const files: Record<string, boolean> = {};
  let sawExplicitFiles = false;
  let sawBroadMutation = false;
  let sawFsMutationCall = false;
  let sawToolOutput = false;
  let sawExecWithoutCommandEvent = false;
  let sawCommandEvent = false;

  const extractOutputChangePaths = (output: unknown): number => {
    const chunks: string[] = [];
    if (typeof output === "string") {
      chunks.push(output);
    } else if (Array.isArray(output)) {
      for (const item of output) {
        if (isRecord(item) && typeof item.text === "string") {
          chunks.push(item.text);
        }
      }
    }
    let added = 0;
    for (const chunk of chunks) {
      for (const rawLine of chunk.split("\n")) {
        const match = rawLine.match(/^([AMD])\s+(.+)$/);
        if (!match) {
          continue;
        }
        const rawPath = (match[2] ?? "").trim();
        if (rawPath.length === 0) {
          continue;
        }
        const rel = toRepoRelativePath(repoRoot, rawPath);
        if (rel !== undefined) {
          files[rel] = true;
          added += 1;
        }
      }
    }
    return added;
  };

  const isPathWithinRepo = (rawCwd: string): boolean => {
    const cleaned = rawCwd.startsWith("file://") ? rawCwd.slice("file://".length) : rawCwd;
    const resolved = path.resolve(cleaned);
    const rootResolved = path.resolve(repoRoot);
    return (
      resolved === rootResolved ||
      resolved.startsWith(rootResolved + path.sep) ||
      rootResolved.startsWith(resolved + path.sep)
    );
  };
  const lines = content.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      continue;
    }
    if (!isRecord(parsed)) {
      continue;
    }
    const topType = asString(parsed.type) ?? "";
    if (topType === "response_item" && isRecord(parsed.payload)) {
      const payload = parsed.payload;
      const pType = asString(payload.type) ?? "";
      if (pType === "custom_tool_call" || pType === "function_call") {
        const name = asString(payload.name) ?? "";
        const inputStr = asString(payload.input) ?? asString(payload.arguments) ?? "";
        if (name === "apply_patch") {
          if (extractPatchPaths(inputStr, repoRoot, files) > 0) {
            sawExplicitFiles = true;
          }
        } else if (name === "exec") {
          if (extractPatchPaths(inputStr, repoRoot, files) > 0) {
            sawExplicitFiles = true;
          }
          if (/\bfs\.(?:writeFile|appendFile|rm|rename|copyFile|mkdir)\b/.test(inputStr)) {
            sawFsMutationCall = true;
          }
          if (/\btools\.(?:exec_command|write_stdin)\b/.test(inputStr)) {
            sawExecWithoutCommandEvent = true;
          }
        } else if (name === "exec_command" || name === "shell" || name === "write_stdin") {
          sawExecWithoutCommandEvent = true;
        }
      } else if (pType === "custom_tool_call_output" || pType === "function_call_output") {
        sawToolOutput = true;
        if (extractOutputChangePaths(payload.output) > 0) {
          sawExplicitFiles = true;
        }
      }
    } else if (topType === "event_msg" && isRecord(parsed.payload)) {
      const payload = parsed.payload;
      if (asString(payload.type) === "item_completed" && isRecord(payload.item)) {
        const item = payload.item;
        if (asString(item.type) === "CommandExecution" && Array.isArray(item.command)) {
          sawCommandEvent = true;
          const cmdParts: string[] = [];
          for (const part of item.command) {
            if (typeof part === "string") {
              cmdParts.push(part);
            }
          }
          const shellCmd = cmdParts.length >= 3 && (cmdParts[1] === "-lc" || cmdParts[1] === "-c")
            ? (cmdParts[2] ?? "")
            : cmdParts.join(" ");
          const cmdCwd = asString(item.cwd);
          const targetsRepo = cmdCwd === undefined || isPathWithinRepo(cmdCwd) || shellCmd.includes(repoRoot);
          if (targetsRepo && !isReadOnlyShellCommand(shellCmd)) {
            sawBroadMutation = true;
          }
        }
      }
    } else if (topType === "assistant" && isRecord(parsed.message) && Array.isArray(parsed.message.content)) {
      for (const block of parsed.message.content) {
        if (!isRecord(block) || asString(block.type) !== "tool_use") {
          continue;
        }
        const name = asString(block.name) ?? "";
        const input = isRecord(block.input) ? block.input : undefined;
        if (name === "Write" || name === "Edit" || name === "MultiEdit" || name === "NotebookEdit") {
          const rawPath = asString(input?.file_path) ?? asString(input?.notebook_path);
          const rel = rawPath !== undefined ? toRepoRelativePath(repoRoot, rawPath) : undefined;
          if (rel !== undefined) {
            files[rel] = true;
            sawExplicitFiles = true;
          }
        } else if (name === "Bash") {
          const cmd = asString(input?.command) ?? "";
          if (!isReadOnlyShellCommand(cmd)) {
            sawBroadMutation = true;
          }
        }
      }
    }
  }
  if (sawBroadMutation || (sawFsMutationCall && !sawToolOutput) || (sawExecWithoutCommandEvent && !sawCommandEvent)) {
    return { mode: "broad", files };
  }
  if (sawExplicitFiles) {
    return { mode: "files", files };
  }
  return { mode: "none", files: {} };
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

  const similarRes = runCommand([kagamiBin, "similar", "--root", repoRoot, "--no-tests", "--format", "json", "--limit", "0"], {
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
    transcript_offset: typeof parsed.transcript_offset === "number" ? parsed.transcript_offset : undefined,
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
  transcriptOffset?: number,
): void {
  const payload: StoredBaseline = {
    version: BASELINE_SCHEMA_VERSION,
    root: repoRoot,
    captured_at: new Date().toISOString(),
    head,
    kagami_version: kagamiVersion,
    dirty_code: dirtyCode,
    ...(transcriptOffset !== undefined ? { transcript_offset: transcriptOffset } : {}),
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
    const transcriptOffset = fileByteSize(asString(event.transcript_path));
    writeBaseline(filePath, repoRoot, snapshot, resolveGitHead(repoRoot), false, resolveKagamiVersion(kagamiBin), transcriptOffset);
  });
  return 0;
}

function handleStop(event: Record<string, unknown>, sessionId: string, repoRoot: string): number {
  const rootDir = stateRoot();
  const filePath = baselineFile(rootDir, sessionId, repoRoot);
  const kagamiBin = resolveKagamiBin();
  if (kagamiBin === undefined) {
    return 0;
  }
  let blockReason: string | undefined;
  const kagamiVersion = resolveKagamiVersion(kagamiBin);
  const transcriptPath = asString(event.transcript_path);
  const currentTranscriptOffset = fileByteSize(transcriptPath);
  withLockedDir(rootDir, () => {
    const previous = readBaseline(filePath);
    const versionChanged = previous !== undefined
      && kagamiVersion.length > 0
      && (previous.kagami_version ?? "") !== kagamiVersion;
    const currentHead = resolveGitHead(repoRoot);
    let touched = previous === undefined
      ? undefined
      : collectTouchedFiles(repoRoot, previous.head ?? "", currentHead);
    if (previous !== undefined && touched !== undefined && transcriptPath !== undefined && previous.transcript_offset !== undefined) {
      const activity = analyzeTranscriptActivity(transcriptPath, previous.transcript_offset, repoRoot);
      if (activity !== undefined) {
        if (activity.mode === "none") {
          touched = {};
        } else if (activity.mode === "files") {
          const filtered: Record<string, boolean> = {};
          for (const key of Object.keys(touched)) {
            if (activity.files[key] === true) {
              filtered[key] = true;
            }
          }
          touched = filtered;
        }
      }
    }
    if (previous !== undefined && touched !== undefined && !hasTouchedCodeFiles(touched)) {
      if (previous.dirty_code === true || currentHead !== (previous.head ?? "") || versionChanged) {
        const refreshed = captureSnapshot(kagamiBin, repoRoot);
        if (refreshed !== undefined) {
          writeBaseline(filePath, repoRoot, refreshed, currentHead, false, kagamiVersion, currentTranscriptOffset);
        }
      }
      return;
    }
    const current = captureSnapshot(kagamiBin, repoRoot);
    if (current === undefined) {
      return;
    }
    const hadTouchedCode = touched !== undefined && hasTouchedCodeFiles(touched);
    writeBaseline(filePath, repoRoot, current, currentHead, hadTouchedCode, kagamiVersion, currentTranscriptOffset);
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
    return handleStop(event, sessionId, repoRoot);
  }
  return 0;
}

runMain("kagami_gate", main);
