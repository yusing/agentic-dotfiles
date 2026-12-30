import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { asString, at, handleVersion, isRecord, programArgs, readEvent, runCommand, runMain, writeJson } from "./lib/hook_runtime.ts";
import { withLockedFile } from "./lib/locked_state.ts";
import { digest, eventSessionId, pruneOldEntries } from "./lib/session_scope.ts";

export const VERSION = "2.2.1";

const BASELINE_SCHEMA_VERSION = 3;
const MAX_REPORTED_PER_CATEGORY = 25;
const WORKTREE_PREFIX = /^\.worktrees\/[^/]+\//;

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
  spans?: Span[];
  detail: string;
};

type WorktreeEdit = { path: string; blob?: string };

type StoredBaseline = {
  version: number;
  root: string;
  captured_at: string;
  head?: string;
  tool_version: string;
  dirty_code?: boolean;
  transcript_offset?: number;
  pending_worktree?: WorktreeEdit[];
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

type SessionEdits = { direct: Set<string>; worktree: WorktreeEdit[]; ranges: Map<string, Span[]> };

// Pin a pending edit while its worktree still exists. A path alone cannot
// identify which session's change landed after the worktree was removed.
function collectLandings(
  root: string, head: string, committed: Set<string>, edits: SessionEdits, touched: Set<string>,
): void {
  const groups = new Map<string, WorktreeEdit[]>();
  const candidates = new Set<string>();
  for (const edit of edits.worktree) {
    const prefix = edit.path.match(WORKTREE_PREFIX)?.[0];
    if (!prefix) continue;
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix)?.push(edit);
    const file = edit.path.slice(prefix.length);
    if (committed.has(file)) candidates.add(file);
  }
  const landed = new Map<string, string>();
  if (candidates.size) {
    const tree = runCommand(["git", "--literal-pathspecs", "ls-tree", "-z", head, "--", ...candidates], { cwd: root });
    if (tree.status === 0) {
      for (const entry of tree.stdout.split("\0")) {
        const match = entry.match(/^\d+ blob ([a-f0-9]+)\t(.*)$/);
        if (match) landed.set(match[2], match[1]);
      }
    }
  }
  const pending: WorktreeEdit[] = [];
  for (const [prefix, group] of groups) {
    const dir = path.join(root, prefix);
    const live = fs.existsSync(path.join(dir, ".git"));
    const fresh = live ? group.filter(edit => !edit.blob && fs.existsSync(path.join(root, edit.path))) : [];
    if (fresh.length) {
      const paths = fresh.map(edit => edit.path.slice(prefix.length));
      const result = runCommand(["git", "hash-object", "--", ...paths], { cwd: dir });
      if (result.status === 0) {
        const blobs = result.stdout.trim().split("\n");
        fresh.forEach((edit, index) => { edit.blob = blobs[index]; });
      }
    }
    for (const edit of group) {
      const file = edit.path.slice(prefix.length);
      // Same-window edits can land and be cleaned up before the first Stop.
      // An older receipt needs a recorded blob, never just the path.
      if (!live && edit.blob === undefined && committed.has(file)) touched.add(file);
      else if (edit.blob && landed.get(file) === edit.blob) touched.add(file);
      else if (live && edit.blob) pending.push(edit);
    }
  }
  edits.worktree = pending;
}

function collectTouchedFiles(
  repoRoot: string, previousHead: string, currentHead: string, edits: SessionEdits,
): Set<string> {
  const touched = new Set<string>();
  const status = edits.direct.size > 0 ? runCommand([
    "git", "--literal-pathspecs", "status", "--porcelain=v1", "-z", "-uall", "--", ...edits.direct,
  ], { cwd: repoRoot }) : undefined;
  if (status && status.status === 0) {
    const entries = status.stdout.split("\0");
    for (let index = 0; index < entries.length; index += 1) {
      const entry = at(entries, index) ?? "";
      if (entry.length <= 3) {
        continue;
      }
      const code = entry.slice(0, 2);
      const filePath = normalizeRepoPath(entry.slice(3));
      if (edits.direct.has(filePath)) touched.add(filePath);
      if (code.indexOf("R") >= 0 || code.indexOf("C") >= 0) {
        index += 1;
      }
    }
  }
  const committed = new Set<string>();
  if (previousHead.length > 0 && currentHead.length > 0 && previousHead !== currentHead) {
    const diff = runCommand(["git", "log", "--first-parent", "--no-merges", "--name-only", "--pretty=format:", "-z", previousHead + ".." + currentHead], {
      cwd: repoRoot,
    });
    if (diff.error === undefined && diff.status === 0) {
      for (const rawPath of diff.stdout.split("\0")) {
        const trimmed = rawPath.replace(/^\n+|\n+$/g, "");
        const filePath = normalizeRepoPath(trimmed);
        committed.add(filePath);
        if (edits.direct.has(filePath)) touched.add(filePath);
      }
    }
  }
  if (edits.worktree.length) collectLandings(repoRoot, currentHead, committed, edits, touched);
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

function toRepoRelativePath(repoRoot: string, resolved: string): string | undefined {
  const rel = path.relative(repoRoot, resolved);
  if (rel.length === 0 || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
    return undefined;
  }
  return normalizeRepoPath(rel);
}

// Mekugi appends the change receipt as its own output block, distinct
// from command stdout. Do not interpret a git status listing as an edit.
function receiptPaths(text: string, record: (name: string, ranges?: Span[]) => void): void {
  const rows = text.replace(/^Shell changed \(mchanges:[^)]+\):[ \n]/, "").trimEnd().split("\n");
  const paths: { name: string; ranges: Span[] }[] = [];
  for (const line of rows) {
    if (/^(?:unchanged |\.{3} \+\d+ more files)/.test(line)) continue;
    const entry = line.match(/^([AMDR]) (\S.*)$/);
    if (!entry) return;
    let name = entry[2].replace(/ \((?:\+\d+\/-\d+[^)]*|mode \d+|binary)\)$/, "");
    if (entry[1] === "R") name = name.split(" -> ")[1] ?? "";
    const ranges: Span[] = [];
    const summary = line.match(/ \(\+\d+\/-\d+ (L[\dL,+-]+)\)$/);
    if (summary) {
      for (const part of (summary[1] ?? "").split(",")) {
        const range = part.match(/^L(\d+)(?:-L(\d+))?$/);
        if (range) ranges.push({ startLine: Number(range[1]), endLine: Number(range[2] ?? range[1]) });
      }
    }
    paths.push({ name, ranges });
  }
  for (const item of paths) record(item.name, item.ranges);
}

// Only completed edits establish ownership. In particular, running an
// unrecognized command, building or rebasing does not claim every Git delta.
type Visit = { offset: number; cwd: string; since?: number };
type Receipt = { offset: number; file: string; ranges: Span[] };

// Hook boundaries are byte offsets, not rows: a directory change is effective
// after its cell's output, including any edits made by that same cell.
function transcriptEdits(transcript: string, start: number, end: number, visits: Visit[]): Receipt[] {
  const files: Receipt[] = [];
  if (start >= end) return files;
  const fd = fs.openSync(transcript, "r");
  let content: string;
  try {
    const buf = Buffer.alloc(end - start);
    const count = fs.readSync(fd, buf, 0, buf.length, start);
    content = buf.toString("utf8", 0, count);
  } finally {
    fs.closeSync(fd);
  }
  let index = 0;
  let pos = start;
  let cwd = visits[0]?.cwd ?? "";
  const record = (name: string, ranges: Span[] = []): void => {
    if (name && isCodeFilePath(name)) files.push({ offset: pos, file: path.resolve(cwd, name), ranges });
  };
  const pending = new Map<string, string>();
  for (const line of content.split("\n")) {
    while (index + 1 < visits.length && (visits[index + 1]?.offset ?? end) <= pos) index++;
    cwd = visits[index]?.cwd ?? cwd;
    pos += Buffer.byteLength(line) + 1;
    if (!/"(?:FileChange|patch_apply_end|tool_use|tool_result)"/.test(line)
        && !(line.includes('"custom_tool_call_output"') && /"(?:Shell changed |[AMDR] |unchanged )/.test(line))) continue;
    let row: unknown;
    try { row = JSON.parse(line); } catch { continue; }
    if (!isRecord(row)) continue;
    const p = row.payload;
    if (row.type === "response_item" && isRecord(p) && p.type === "custom_tool_call_output" && p.success !== false) {
      if (Array.isArray(p.output)) {
        for (const block of p.output) {
          if (isRecord(block) && typeof block.text === "string") receiptPaths(block.text, record);
        }
      }
    } else if (row.type === "event_msg" && isRecord(p)) {
      const edit = p.type === "item_completed" && isRecord(p.item) && p.item.type === "FileChange"
        && p.item.status === "completed" ? p.item
        : p.type === "patch_apply_end" && p.success === true ? p : undefined;
      if (edit && isRecord(edit.changes)) {
        for (const name of Object.keys(edit.changes)) record(name);
      }
    } else if (isRecord(row.message) && Array.isArray(row.message.content)) {
      for (const block of row.message.content) {
        if (!isRecord(block)) continue;
        if (row.type === "assistant" && block.type === "tool_use" && isRecord(block.input)
            && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(asString(block.name) ?? "")) {
          const name = asString(block.input.file_path) ?? asString(block.input.notebook_path);
          if (name && typeof block.id === "string") pending.set(block.id, path.resolve(asString(row.cwd) ?? cwd, name));
        } else if (row.type === "user" && block.type === "tool_result" && !block.is_error) {
          const name = pending.get(asString(block.tool_use_id) ?? "");
          if (name) record(name);
        }
      }
    }
  }
  return files;
}

function checkoutEdits(receipts: Receipt[], from: number, repoRoot: string, pending: WorktreeEdit[]): SessionEdits {
  const direct = new Set<string>();
  const worktree = new Map<string, WorktreeEdit>();
  const ranges = new Map<string, Span[]>();
  for (const edit of pending) worktree.set(edit.path, edit);
  for (const receipt of receipts) {
    if (receipt.offset <= from) continue;
    const rel = toRepoRelativePath(repoRoot, receipt.file);
    if (!rel) continue;
    const file = rel.replace(WORKTREE_PREFIX, "");
    if (file === rel) direct.add(rel);
    else worktree.set(rel, { path: rel });
    if (!ranges.has(file)) ranges.set(file, []);
    ranges.get(file)?.push(...receipt.ranges);
  }
  return { direct, worktree: Array.from(worktree.values()), ranges };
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
      key: "dead:" + item.key, files: [item.file], spans: [item.span], category: "dead symbols (Kagami)",
      detail: loc + " `" + item.symbol + "` (" + meta + ")",
    });
  }
  for (const item of similar) {
    const locA = formatLocation(item.fileA, item.spanA);
    const locB = formatLocation(item.fileB, item.spanB);
    const score = item.score.toFixed(2);
    const label = item.matchKind.length > 0 ? score + " (" + item.matchKind + ")" : score;
    findings.push({
      key: "similar:" + item.key, files: [item.fileA, item.fileB], spans: [item.spanA, item.spanB], category: "similar pairs (Kagami)",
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
  const pending: WorktreeEdit[] = [];
  if (Array.isArray(parsed.pending_worktree)) {
    for (const edit of parsed.pending_worktree) {
      // Older path-only receipts can still be pinned if the tree is live.
      if (typeof edit === "string") pending.push({ path: edit, blob: "" });
      else if (isRecord(edit) && typeof edit.path === "string" && typeof edit.blob === "string") {
        pending.push({ path: edit.path, blob: edit.blob });
      }
    }
  }
  return {
    version: BASELINE_SCHEMA_VERSION,
    root: asString(parsed.root) ?? "",
    captured_at: asString(parsed.captured_at) ?? "",
    head: asString(parsed.head) ?? "",
    tool_version: parsed.tool_version,
    dirty_code: parsed.dirty_code === true,
    transcript_offset: typeof parsed.transcript_offset === "number" ? parsed.transcript_offset : undefined,
    pending_worktree: pending,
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
  pendingWorktree?: WorktreeEdit[],
): void {
  const payload: StoredBaseline = {
    version: BASELINE_SCHEMA_VERSION,
    root: repoRoot,
    captured_at: new Date().toISOString(),
    head,
    tool_version: toolVersion,
    dirty_code: dirtyCode,
    transcript_offset: transcriptOffset,
    pending_worktree: pendingWorktree,
    keys: uniqueKeys(findings.map((item) => item.key)),
  };
  saveBaseline(filePath, payload);
}

function saveBaseline(filePath: string, payload: StoredBaseline): void {
  saveState(filePath, JSON.stringify(payload));
}

function saveState(filePath: string, data: string): void {
  const tmpPath = filePath + "." + String(process.pid) + ".tmp";
  fs.writeFileSync(tmpPath, data + "\n", { mode: 0o600 });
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
    // Prefer source attribution when available; otherwise Togi only identifies a build.
    findings.push({
      key: JSON.stringify([rule, element, state]),
      category: "visual defects (Togi)", files: location ? [location] : [],
      detail: (location ? location + " " : "") + state + " [" + rule + "] " + element + ": " + message,
    });
  }
  return findings;
}

// A receipt may point outside every visited checkout (absolute edits and
// command-level workdirs). Without a before-scan, only report findings whose
// own definition overlaps added lines, never the rest of a dirty file.
function receiptBase(root: string, paths: Set<string>, since?: number): string {
  if (since === undefined || !paths.size) return "";
  // No initial HEAD for an unvisited checkout. Bound the comparison to
  // commits in this receipt window that touched these exact paths.
  const result = runCommand(["git", "--literal-pathspecs", "log", "--first-parent", "--no-merges",
    "--since=@" + String(since), "--format=%P", "--", ...paths], { cwd: root });
  if (result.status !== 0) return "";
  return result.stdout.trim().split("\n").pop() ?? "";
}

function addedLines(root: string, file: string, base: string): Span[] {
  const diff = runCommand(["git", "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
    "--unified=0", base || "HEAD", "--", file], { cwd: root });
  const ranges: Span[] = [];
  for (const line of diff.stdout.split("\n")) {
    const match = line.match(/^@@ -[0-9,]+ \+(\d+)(?:,(\d+))? @@/);
    if (!match) continue;
    const startLine = Number(match[1]);
    const count = Number(match[2] ?? "1");
    if (count > 0) ranges.push({ startLine, endLine: startLine + count - 1 });
  }
  if (!ranges.length && runCommand(["git", "--literal-pathspecs", "ls-files",
      "--others", "--exclude-standard", "--", file], { cwd: root }).stdout.trim()) {
    ranges.push({ startLine: 1, endLine: Number.MAX_SAFE_INTEGER });
  }
  return ranges;
}

type Window = {
  offset?: number;
  from: number;
  receipts: Receipt[];
  retry: boolean;
  preserve: boolean;
  since?: number;
};

function checkTool(
  window: Window, rootDir: string, sessionId: string,
  repoRoot: string, start: boolean, build: string, added: Finding[],
  refresh: Array<() => void>,
): void {
  const visual = build.length > 0;
  const tool = visual ? "togi" : "kagami";
  const filePath = path.join(rootDir, digest(sessionId, repoRoot, tool, build) + ".json");
  const previous = readBaseline(filePath);
  const offset = window.offset;
  let edits: SessionEdits | undefined;
  if (start && previous && window.preserve) return;
  if (!start && previous) {
    if (offset === undefined) return;
    const from = previous.transcript_offset ?? offset;
    const pending = previous.pending_worktree ?? [];
    if (from === offset && !pending.length) return;
    edits = checkoutEdits(window.receipts, from, repoRoot, pending);
    if (edits.direct.size === 0 && edits.worktree.length === 0) {
      // Consume this window even when HEAD moved under a read-only task.
      previous.transcript_offset = offset;
      refresh.push(() => saveBaseline(filePath, previous));
      return;
    }
  }
  if (!start && !previous && !visual) {
    edits = checkoutEdits(window.receipts, window.from, repoRoot, []);
  }
  const bin = resolveTool(tool, visual ? process.env.TOGI_BIN : process.env.KAGAMI_BIN);
  const version = runCommand([bin, "--version"]);
  if (version.status !== 0) { window.retry = true; return; }
  const toolVersion = version.stdout.trim();
  const currentHead = resolveGitHead(repoRoot);
  const base = previous?.head ?? (edits ? receiptBase(repoRoot, edits.direct, window.since) : "");
  const touched = edits
    ? collectTouchedFiles(repoRoot, base, currentHead, edits)
    : undefined;
  const changed = touched !== undefined && touched.size > 0;
  const comparable = previous !== undefined && previous.tool_version === toolVersion;
  const pending = edits?.worktree ?? [];
  if (!start && !changed && previous && comparable && !previous.dirty_code && previous.head === currentHead) {
    previous.transcript_offset = offset;
    previous.pending_worktree = pending;
    refresh.push(() => saveBaseline(filePath, previous));
    return;
  }
  const current = visual ? captureTogi(bin, repoRoot, build) : captureKagami(bin, repoRoot);
  if (current === undefined) { window.retry = true; return; }
  refresh.push(() => writeBaseline(filePath, repoRoot, current, currentHead, changed, toolVersion, offset, pending));
  if ((previous && !comparable) || !changed || touched === undefined) return;
  const seen = keySet(previous?.keys ?? []);
  const lines = new Map<string, Span[]>();
  for (const item of current) {
    if (seen[item.key]) continue;
    let relevant = item.files.length === 0;
    for (let i = 0; i < item.files.length; i++) {
      const file = normalizeRepoPath(item.files[i] ?? "");
      if (!touched.has(file)) continue;
      const receiptLines = edits?.ranges.get(file) ?? [];
      if (previous && (visual || !receiptLines.length)) {
        relevant = true;
        break;
      }
      if (!previous && !lines.has(file)) lines.set(file, addedLines(repoRoot, file, base));
      const span = item.spans?.[i];
      const start = span?.startLine ?? 0;
      const end = span?.endLine ?? start;
      const overlaps = (range: Span): boolean =>
        start <= (range.endLine ?? 0) && end >= (range.startLine ?? 1);
      if (receiptLines.length && !receiptLines.some(overlaps)) continue;
      if (previous || lines.get(file)?.some(overlaps)) relevant = true;
    }
    if (relevant) {
      seen[item.key] = true;
      added.push(item);
    }
  }
}

type History = { roots: string[]; visits: Visit[] };

function readHistory(file: string): History {
  if (fs.existsSync(file)) {
    try { return JSON.parse(fs.readFileSync(file, "utf8")) as History; } catch { /* restart */ }
  }
  return { roots: [], visits: [] };
}

function runChecks(event: Record<string, unknown>, sessionId: string, repoRoot: string, start: boolean): number {
  const rootDir = stateRoot();
  const state = path.join(rootDir, digest(sessionId));
  const file = state + ".visits";
  const transcript = asString(event.transcript_path);
  const offset = typeof event.offset === "number" ? event.offset : fileByteSize(transcript);
  // A single decision covers all checkouts. Do not advance any scanner until
  // the entire result is ready: a timeout in another project must be retryable.
  withLockedFile(state + ".lock", () => {
    const history = readHistory(file);
    const since = Math.floor(Date.now() / 1000);
    // Sessions that started before route tracking may still have an
    // unconsumed baseline window. Keep its original receipt boundary.
    if (!start && !history.visits.length && repoRoot) {
      const prior = readBaseline(path.join(rootDir, digest(sessionId, repoRoot, "kagami", "") + ".json"));
      if (prior?.transcript_offset !== undefined) {
        history.visits.push({ offset: prior.transcript_offset, cwd: asString(event.cwd) ?? repoRoot });
      }
    }
    const from = history.visits[0]?.offset ?? offset ?? 0;
    const window: Window = {
      offset, from, receipts: [], retry: false,
      preserve: event.preserve === true, since: history.visits[0]?.since,
    };
    const roots = start ? [repoRoot] : history.roots;
    if (!start) {
      if (repoRoot && !roots.includes(repoRoot)) roots.push(repoRoot);
      if (transcript && offset !== undefined && from < offset) {
        try { window.receipts = transcriptEdits(transcript, from, offset, history.visits); }
        catch { return; }
      }
      // Discover other checkouts only from completed edits, not command cwd
      // or unrelated status entries. A pending linked-tree landing is checked
      // against its primary checkout even after the tree has been removed.
      const dirs = new Set<string>();
      for (const receipt of window.receipts) {
        const dir = path.dirname(receipt.file);
        if (dirs.has(dir)) continue;
        dirs.add(dir);
        if (!fs.existsSync(dir)) continue;
        const owner = resolveGitRoot(dir);
        if (owner && !roots.includes(owner)) roots.push(owner);
      }
    }
    const refresh: Array<() => void> = [];
    const reasons: string[] = [];
    for (const root of roots) {
      if (!fs.existsSync(path.join(root, ".git"))) continue;
      const added: Finding[] = [];
      checkTool(window, rootDir, sessionId, root, start, "", added, refresh);
      const config = runCommand(["git", "config", "--local", "--get", "baseline.togiBuild"], { cwd: root });
      const build = config.stdout.trim();
      if (config.status === 0 && build && fs.existsSync(path.join(root, build))) {
        checkTool(window, rootDir, sessionId, root, start, build, added, refresh);
      }
      if (added.length) reasons.push(root + ":\n" + formatBlockReason(added));
    }
    if (reasons.length) writeJson({ decision: "block", reason: reasons.join("\n\n") });
    for (const save of refresh) save();
    if (!start && offset !== undefined && !window.retry) {
      history.visits = [{ offset, since, cwd: asString(event.cwd) ?? repoRoot }];
      saveState(file, JSON.stringify(history));
    }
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
  const repoRoot = resolveGitRoot(cwd) ?? "";
  const eventName = asString(event.hook_event_name) ?? "";
  const effectiveMode = modeOverride.length > 0
    ? modeOverride
    : (eventName === "SessionStart" || eventName === "CwdChanged" ? "start" : (eventName === "Stop" ? "stop" : ""));
  if (effectiveMode === "start") {
    const rootDir = stateRoot();
    const state = path.join(rootDir, digest(sessionId));
    const file = state + ".visits";
    const offset = fileByteSize(asString(event.transcript_path)) ?? 0;
    const reset = event.source === "startup" || event.source === "clear";
    if (reset) pruneOldEntries(rootDir, { directories: false, files: true });
    const capture = withLockedFile(state + ".route-lock", () => {
      const history: History = reset ? { roots: [], visits: [] } : readHistory(file);
      const first = repoRoot !== "" && !history.roots.includes(repoRoot);
      if (first) history.roots.push(repoRoot);
      history.visits.push({ offset, cwd, since: Math.floor(Date.now() / 1000) });
      saveState(file, JSON.stringify(history));
      return first;
    }, true);
    if (!capture) return 0;
    const payload = JSON.stringify({
      session_id: sessionId, cwd: repoRoot, offset, preserve: !reset,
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
