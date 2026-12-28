import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { asString, at, handleVersion, isRecord, programArgs, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { withLockedFile } from "./lib/locked_state.ts";
import { digest, eventSessionId, pruneOldEntries } from "./lib/session_scope.ts";

export const VERSION = "2.0.0";

const BASELINE_SCHEMA_VERSION = 3;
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

type Finding = {
  key: string;
  category: string;
  files: string[];
  detail: string;
};

type StoredBaseline = {
  version: number;
  root: string;
  captured_at: string;
  head?: string;
  tool_version: string;
  dirty_code?: boolean;
  transcript_offset?: number;
  keys: string[];
};

function stateRoot(): string {
  const stateHome = process.env.XDG_STATE_HOME || path.join(process.env.HOME || os.homedir(), ".local", "state");
  return path.join(stateHome, "baseline-gate");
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
    ext === ".less" ||
    ext === ".sass" ||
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

function resolveTool(name: string, override: string | undefined): string {
  if (override !== undefined && override.trim().length > 0) return override.trim();
  const probe = runCommand([name, "--version"]);
  if (probe.status === 0) return name;
  const home = process.env.HOME || os.homedir();
  for (const dir of [".local/bin", ".cargo/bin", ".local/share/mise/shims"]) {
    const candidate = path.join(home, dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return name;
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

function captureKagami(kagamiBin: string, repoRoot: string): Finding[] | undefined {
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

  const findings: Finding[] = [];
  for (const item of dead) {
    const loc = formatLocation(item.file, item.span);
    const meta = [item.kind, item.reason, item.confidence].filter((part) => part.length > 0).join(", ");
    findings.push({
      key: "dead:" + item.key, files: [item.file], category: "dead symbols (Kagami)",
      detail: loc + " `" + item.symbol + "` (" + meta + ")",
    });
  }
  for (const item of similar) {
    const locA = formatLocation(item.fileA, item.spanA);
    const locB = formatLocation(item.fileB, item.spanB);
    const score = item.score.toFixed(2);
    const label = item.matchKind.length > 0 ? score + " (" + item.matchKind + ")" : score;
    findings.push({
      key: "similar:" + item.key, files: [item.fileA, item.fileB], category: "similar pairs (Kagami)",
      detail: label + ": " + locA + " `" + item.symbolA + "` <-> " + locB + " `" + item.symbolB + "`",
    });
  }
  return findings;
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
    typeof parsed.tool_version !== "string" ||
    !Array.isArray(parsed.keys)
  ) {
    return undefined;
  }
  const keys: string[] = [];
  for (const key of parsed.keys) {
    if (typeof key !== "string") return undefined;
    keys.push(key);
  }
  return {
    version: BASELINE_SCHEMA_VERSION,
    root: asString(parsed.root) ?? "",
    captured_at: asString(parsed.captured_at) ?? "",
    head: asString(parsed.head) ?? "",
    tool_version: parsed.tool_version,
    dirty_code: parsed.dirty_code === true,
    transcript_offset: typeof parsed.transcript_offset === "number" ? parsed.transcript_offset : undefined,
    keys,
  };
}

function writeBaseline(
  filePath: string,
  repoRoot: string,
  findings: Finding[],
  head: string,
  dirtyCode: boolean,
  toolVersion: string,
  transcriptOffset?: number,
): void {
  const payload: StoredBaseline = {
    version: BASELINE_SCHEMA_VERSION,
    root: repoRoot,
    captured_at: new Date().toISOString(),
    head,
    tool_version: toolVersion,
    dirty_code: dirtyCode,
    ...(transcriptOffset !== undefined ? { transcript_offset: transcriptOffset } : {}),
    keys: uniqueKeys(findings.map((item) => item.key)),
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

function formatBlockReason(findings: Finding[]): string {
  const lines = ["New findings since the last baseline (baseline refreshed):"];
  const categories = uniqueKeys(findings.map((item) => item.category));
  for (const category of categories) {
    const items = findings.filter((item) => item.category === category);
    lines.push("New " + category + " (" + String(items.length) + "):");
    for (const item of items.slice(0, MAX_REPORTED_PER_CATEGORY)) {
      lines.push("- " + item.detail);
    }
    if (items.length > MAX_REPORTED_PER_CATEGORY) {
      lines.push("- ... and " + String(items.length - MAX_REPORTED_PER_CATEGORY) + " more");
    }
  }
  lines.push("Fix unintended findings. If intentional, you may stop again without editing.");
  return lines.join("\n");
}

function captureTogi(bin: string, root: string, build: string): Finding[] | undefined {
  const args = ["timeout", "-k", "5", "180", bin, "check", build, "--format", "json", "--report-only"];
  if (fs.existsSync(path.join(root, "src"))) args.push("--source", "src");
  const result = runCommand(args, { cwd: root });
  if (result.status !== 0) return undefined;
  let report: unknown;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
  if (!isRecord(report) || !Array.isArray(report.findings)) return undefined;
  const coverage = report.coverage;
  if (!isRecord(coverage) || typeof coverage.rendered !== "number" ||
      (coverage.rendered === 0 && (!Array.isArray(coverage.partial) || !coverage.partial.length))) {
    return undefined;
  }
  const findings: Finding[] = [];
  for (const item of report.findings) {
    if (!isRecord(item)) return undefined;
    const rule = asString(item.rule);
    const element = asString(item.element);
    const message = asString(item.message);
    const state = asString(item.state);
    if (!rule || !element || !message || !state) return undefined;
    const source = asString(item.source) ?? "";
    const story = asString(item.story_file) ?? "";
    const location = source ? "src/" + source : story;
    // A shared style edit can break an otherwise untouched component.
    findings.push({
      key: JSON.stringify([rule, element, state]),
      category: "visual defects (Togi)", files: [],
      detail: (location ? location + " " : "") + state + " [" + rule + "] " + element + ": " + message,
    });
  }
  return findings;
}

function checkTool(
  event: Record<string, unknown>, rootDir: string, sessionId: string,
  repoRoot: string, start: boolean, build: string, added: Finding[],
  refresh: Array<() => void>,
): void {
  const visual = build.length > 0;
  const tool = visual ? "togi" : "kagami";
  const filePath = path.join(rootDir, digest(sessionId, repoRoot, tool, build) + ".json");
  const previous = readBaseline(filePath);
  const source = asString(event.source);
  if (start && previous && (source === "resume" || source === "compact")) return;

  const bin = resolveTool(tool, visual ? process.env.TOGI_BIN : process.env.KAGAMI_BIN);
  const version = runCommand([bin, "--version"]);
  if (version.status !== 0) return;
  const toolVersion = version.stdout.trim();
  const transcriptPath = asString(event.transcript_path);
  const offset = fileByteSize(transcriptPath);
  const currentHead = resolveGitHead(repoRoot);
  let touched = start || previous === undefined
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

  const changed = touched !== undefined && hasTouchedCodeFiles(touched);
  const comparable = previous !== undefined && previous.tool_version === toolVersion;
  if (!start && !changed && previous && comparable && !previous.dirty_code && previous.head === currentHead) return;
  const current = visual ? captureTogi(bin, repoRoot, build) : captureKagami(bin, repoRoot);
  if (current === undefined) return;
  refresh.push(() => writeBaseline(filePath, repoRoot, current, currentHead, changed, toolVersion, offset));
  if (!previous || !comparable || !changed || touched === undefined) return;
  const seen = keySet(previous.keys);
  for (const item of current) {
    if (seen[item.key]) continue;
    let relevant = item.files.length === 0;
    for (const file of item.files) {
      if (touched[normalizeRepoPath(file)]) relevant = true;
    }
    if (relevant) {
      seen[item.key] = true;
      added.push(item);
    }
  }
}

function runChecks(event: Record<string, unknown>, sessionId: string, repoRoot: string, start: boolean): number {
  const rootDir = stateRoot();
  if (start) pruneOldEntries(rootDir, { directories: false, files: true });
  const lock = path.join(rootDir, digest(sessionId, repoRoot) + ".lock");
  withLockedFile(lock, () => {
    const added: Finding[] = [];
    const refresh: Array<() => void> = [];
    checkTool(event, rootDir, sessionId, repoRoot, start, "", added, refresh);
    const config = runCommand(["git", "config", "--local", "--get", "baseline.togiBuild"], { cwd: repoRoot });
    const build = config.stdout.trim();
    if (config.status === 0 && build && fs.existsSync(path.join(repoRoot, build))) {
      checkTool(event, rootDir, sessionId, repoRoot, start, build, added, refresh);
    }
    // A timeout during either scan must leave unreported findings retryable.
    if (added.length > 0) writeJson({ decision: "block", reason: formatBlockReason(added) });
    for (const save of refresh) save();
  }, true);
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
        process.stderr.write("baseline_gate: --mode must be start or stop\n");
        return undefined;
      }
      mode = value;
      index += 1;
      continue;
    }
    process.stderr.write("baseline_gate: unknown option: " + arg + "\n");
    return undefined;
  }
  return mode;
}

function main(): number {
  if (handleVersion(VERSION)) {
    return 0;
  }
  const args = programArgs();
  if (args[0] === "--capture") {
    const event = JSON.parse(args[1] ?? "{}");
    return runChecks(event, event.session_id, event.cwd, true);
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
    const payload = JSON.stringify({
      session_id: sessionId, cwd: repoRoot, source: asString(event.source),
      transcript_path: asString(event.transcript_path),
    });
    runCommand(["sh", "-c", `
      if command -v setsid >/dev/null 2>&1; then set -- setsid "$@"; fi
      nohup "$@" </dev/null >/dev/null 2>&1 &
    `, "sh", process.argv[1] ?? "", "--capture", payload]);
    return 0;
  }
  if (effectiveMode === "stop") {
    return runChecks(event, sessionId, repoRoot, false);
  }
  return 0;
}

runMain("baseline_gate", main);
