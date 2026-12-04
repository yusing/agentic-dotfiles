import { syntax, expandTabs, diffWordsWithSpace } from "./syntax.js";
export { syntax, expandTabs } from "./syntax.js";

function displayPath(value) {
  const unquoted = value.startsWith('"') ? value.slice(1, -1).replace(/\\([0-7]{1,3}|.)/g, (_, escape) => {
    const special = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
    return /^[0-7]/.test(escape) ? String.fromCharCode(parseInt(escape, 8)) : special[escape] ?? escape;
  }) : value;
  return unquoted.replace(/^[ab]\//, "");
}

function markChanges(rows, ranges) {
  let offset = 0, rangeIndex = 0;
  for (const row of rows) {
    const spans = [];
    for (const span of row.spans) {
      let start = 0;
      while (start < span.text.length) {
        while (ranges[rangeIndex]?.[1] <= offset) rangeIndex++;
        const range = ranges[rangeIndex];
        const changed = Boolean(range && range[0] <= offset);
        const length = Math.min(span.text.length - start, range ? (changed ? range[1] : range[0]) - offset : Infinity);
        spans.push({ ...span, text: span.text.slice(start, start + length), changed });
        start += length; offset += length;
      }
    }
    row.spans = spans;
    offset++; // The newline separating rows participates in the word diff.
  }
}

function wordRanges(before, after) {
  const changes = diffWordsWithSpace(before, after, { maxEditLength: 256 });
  const oldRanges = [], newRanges = [];
  if (changes) {
    let old = 0, next = 0;
    for (const change of changes) {
      if (change.removed) oldRanges.push([old, old + change.value.length]);
      if (change.added) newRanges.push([next, next + change.value.length]);
      if (!change.added) old += change.value.length;
      if (!change.removed) next += change.value.length;
    }
    return [oldRanges, newRanges];
  }
  // High edit distance must not turn highlighting off or run unbounded Myers
  // work on the UI thread. Keep an ordered common-token subsequence instead.
  // It need not be the shortest edit script, but every retained token is equal.
  const tokens = value => [...value.matchAll(/[\p{L}\p{N}_]+|\s+|[^\s]/gu)];
  const old = tokens(before), next = tokens(after), positions = new Map();
  for (let i = 0; i < next.length; i++) {
    let entry = positions.get(next[i][0]);
    if (!entry) positions.set(next[i][0], entry = { indexes: [], cursor: 0 });
    entry.indexes.push(i);
  }
  const range = token => [token.index, token.index + token[0].length];
  let cursor = 0;
  for (const token of old) {
    const entry = positions.get(token[0]);
    while (entry && entry.indexes[entry.cursor] < cursor) entry.cursor++;
    const match = entry?.indexes[entry.cursor];
    if (match === undefined) oldRanges.push(range(token));
    else {
      while (cursor < match) newRanges.push(range(next[cursor++]));
      cursor++;
    }
  }
  while (cursor < next.length) newRanges.push(range(next[cursor++]));
  return [oldRanges, newRanges];
}

export function decorateChunk(chunk) {
  const { rows, path } = chunk;
  chunk.prepared = true;
  if (rows.some(row => row.kind === "-")) syntax(rows.filter(row => row.kind !== "+"), path);
  syntax(rows.filter(row => row.kind !== "-"), path);
  for (let i = 0; chunk.words && i < rows.length;) {
    if (rows[i].kind === " ") { i++; continue; }
    const removed = [], added = [];
    while (i < rows.length && rows[i].kind !== " ") {
      (rows[i].kind === "-" ? removed : added).push(rows[i++]);
    }
    if (!removed.length || !added.length) continue;
    const [oldRanges, newRanges] = wordRanges(removed.map(row => row.text).join("\n"), added.map(row => row.text).join("\n"));
    markChanges(removed, oldRanges); markChanges(added, newRanges);
  }
  // Rendering chunks are not semantic change boundaries. Pair corresponding
  // replacement lines across chunks/pages without retaining one giant block.
  if (!chunk.words) for (const row of rows) {
    if (!row.words) continue;
    const ranges = row.words.ranges ??= wordRanges(row.words.before, row.words.after);
    markChanges([row], ranges[row.kind === "-" ? 0 : 1]);
  }
  for (const row of rows) expandTabs(row);
}

// Keep completed chunks stable across page boundaries, including prepared syntax.
// The last (at most forty) hunk rows wait for their next neighbor before deciding
// whether a change crosses the chunk boundary and needs line-paired highlighting.
export class DiffParser {
  constructor(fallbackPath = "") {
    this.fallbackPath = fallbackPath; this.rows = []; this.chunks = [];
    this.file = null; this.hunk = false; this.pending = []; this.previousKind = null;
    this.removed = []; this.addedIndex = 0; this.rowChunks = new WeakMap(); this.dirtyChunks = new Set();
    this.hunkCount = 0; this.lastHunkLine = null;
  }

  flushChunk(nextKind = null) {
    const part = this.pending;
    if (!part.length) return;
    const splitChange = (this.previousKind !== null && this.previousKind !== " " && part[0].kind !== " ")
      || (nextKind !== null && nextKind !== " " && part.at(-1).kind !== " ");
    const chunk = { rows: part, path: this.file.path, start: part[0].position, end: part.at(-1).position + 1, words: !splitChange };
    this.header.chunks.push(chunk); this.chunks.push(chunk);
    for (const row of part) this.rowChunks.set(row, chunk);
    this.previousKind = part.at(-1).kind; this.pending = [];
  }

  finishHunk() { this.flushChunk(); this.hunk = false; this.removed = []; this.addedIndex = 0; }

  startFile(path) {
    this.file = { kind: "file", path, text: path, height: this.rows.length ? 48 : 38, add: 0, del: 0,
      oldHeader: null, newHeader: null, newFileMode: null, deletedFileMode: null, untracked: false };
    this.fileHasHunks = false;
    this.lastHunkLine = null;
    this.rows.push(this.file);
  }

  append(lines, final = false) {
    for (const line of lines) {
      if (line.startsWith("diff --git ")) {
        this.finishHunk();
        const paths = line.slice(11);
        // Read commands disable renames, so both escaped paths have equal lengths.
        this.startFile(displayPath(paths.slice(0, (paths.length - 1) / 2)));
        continue;
      }
      if (!this.hunk && this.file && line.startsWith("new file mode ")) {
        this.file.newFileMode = line;
        this.rows.push({ kind: "meta", text: line, height: 22 });
        continue;
      }
      if (!this.hunk && this.file && line.startsWith("deleted file mode ")) {
        this.file.deletedFileMode = line;
        this.rows.push({ kind: "meta", text: line, height: 22 });
        continue;
      }
      if (!this.hunk && this.file && line === "New file") {
        this.file.untracked = true;
        this.rows.push({ kind: "meta", text: line, height: 22 });
        continue;
      }
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: ?(.*))?$/.exec(line);
      if (match) {
        this.finishHunk();
        if (!this.file) this.startFile(this.fallbackPath || "Changes");
        this.old = +match[1]; this.next = +match[3]; this.hunk = true; this.previousKind = null;
        this.oldLeft = +(match[2] ?? 1); this.newLeft = +(match[4] ?? 1); this.fileHasHunks = true;
        this.lastHunkLine = null;
        const at = match[4] === "0" ? this.old : this.next;
        this.header = { kind: "hunk", text: `${this.file.path}:${at}${match[5] ? ` · ${match[5]}` : ""}`, height: 30, chunks: [],
          file: this.file, oldStart: +match[1], oldCount: +(match[2] ?? 1), newStart: +match[3], newCount: +(match[4] ?? 1),
          hunkIndex: this.hunkCount++, lines: [] };
        this.rows.push(this.header); continue;
      }
      const kind = line[0];
      if (!this.hunk && /^(---|\+\+\+) /.test(line)) {
        const path = line.slice(4) === "/dev/null" ? this.fallbackPath : displayPath(line.slice(4));
        if (line.startsWith("--- ") && (!this.file || this.fileHasHunks)) this.startFile(path);
        if (this.file) {
          if (line.startsWith("--- ")) this.file.oldHeader = line;
          else this.file.newHeader = line;
          if (line.slice(4) !== "/dev/null") this.file.text = this.file.path = path;
        }
        continue;
      }
      // Live diff tails may begin inside a hunk, with no trustworthy line numbers.
      if (!this.hunk && this.partial && ["-", "+", " "].includes(kind)) {
        if (!this.file) this.startFile(this.fallbackPath || "Changes");
        this.hunk = true; this.header = { chunks: [], file: this.file, lines: [] }; this.old = this.next = undefined;
        this.oldLeft = this.newLeft = Infinity; this.previousKind = null;
      }
      if (this.hunk && ["-", "+", " "].includes(kind)) {
        if (this.pending.length === 40) this.flushChunk(kind);
        const row = { kind, text: line.slice(1), height: 22, position: this.rows.length, spans: [{ text: line.slice(1), role: "plain" }],
          file: this.file, hunk: this.header, hunkLineIndex: this.header.lines.length };
        if (kind === " " || kind === "-" && this.addedIndex) { this.removed = []; this.addedIndex = 0; }
        if (kind === "-") this.removed.push(row);
        if (kind === "+") {
          const before = this.removed[this.addedIndex++];
          if (before) {
            before.words = row.words = { before: before.text, after: row.text };
            const chunk = this.rowChunks.get(before);
            if (chunk && !chunk.words) { chunk.prepared = false; this.dirtyChunks.add(chunk); }
          }
        }
        expandTabs(row);
        if (kind !== "+") { if (this.old != null) row.oldNumber = this.old++; this.oldLeft--; }
        if (kind !== "-") { if (this.next != null) row.newNumber = this.next++; this.newLeft--; }
        if (kind === "+") this.file.add++;
        if (kind === "-") this.file.del++;
        this.header.lines.push(row);
        this.lastHunkLine = row;
        this.pending.push(row); this.rows.push(row);
        if (this.oldLeft <= 0 && this.newLeft <= 0) this.finishHunk();
        continue;
      }
      if (line.startsWith("\\ ") && this.lastHunkLine) {
        this.lastHunkLine.noNewline = true;
        this.lastHunkLine = null;
        this.rows.push({ kind: "meta", text: line.replace(/^\\ /, ""), height: 22 });
        continue;
      }
      if (!this.hunk && /^index [0-9a-f]+\.\.[0-9a-f]+/.test(line)) continue;
      if (line || this.rows.length) this.rows.push({ kind: "meta", text: line.replace(/^\\ /, ""), height: 22 });
    }
    if (final) this.finishHunk();
  }
}

function patchHeaderPath(prefix, path) {
  const full = `${prefix}/${path}`;
  if (!/["\t\r\n\\]/.test(full)) return full;
  return `"${full.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`;
}

// Build a unified diff patch for a whole hunk or a subset of its +/- lines.
// `selectedLineIndices` is null for the whole hunk, or a Set of hunkLineIndex values.
export function buildHunkPatch(hunk, { selectedLineIndices = null, reverse = false } = {}) {
  if (!hunk?.file || !hunk.lines?.length) return null;
  const outLines = [];
  let oldCount = 0, newCount = 0, hasChanges = false;
  for (let i = 0; i < hunk.lines.length; i++) {
    const row = hunk.lines[i];
    const picked = selectedLineIndices === null || selectedLineIndices.has(i);
    if (row.kind === " ") {
      outLines.push(` ${row.text}`);
      oldCount++; newCount++;
      if (row.noNewline) outLines.push("\\ No newline at end of file");
    } else if (!reverse) {
      if (row.kind === "+") {
        if (!picked) continue;
        outLines.push(`+${row.text}`);
        newCount++; hasChanges = true;
        if (row.noNewline) outLines.push("\\ No newline at end of file");
      } else if (row.kind === "-") {
        if (picked) {
          outLines.push(`-${row.text}`);
          oldCount++; hasChanges = true;
        } else {
          outLines.push(` ${row.text}`);
          oldCount++; newCount++;
        }
        if (row.noNewline) outLines.push("\\ No newline at end of file");
      }
    } else {
      if (row.kind === "+") {
        if (picked) {
          outLines.push(`+${row.text}`);
          newCount++; hasChanges = true;
        } else {
          outLines.push(` ${row.text}`);
          oldCount++; newCount++;
        }
        if (row.noNewline) outLines.push("\\ No newline at end of file");
      } else if (row.kind === "-") {
        if (!picked) continue;
        outLines.push(`-${row.text}`);
        oldCount++; hasChanges = true;
        if (row.noNewline) outLines.push("\\ No newline at end of file");
      }
    }
  }
  if (!hasChanges) return null;
  const file = hunk.file;
  const aPath = patchHeaderPath("a", file.path), bPath = patchHeaderPath("b", file.path);
  let oldHeader = file.oldHeader ?? (file.untracked ? "--- /dev/null" : `--- ${aPath}`);
  let newHeader = file.newHeader ?? `+++ ${bPath}`;
  const modeHeaders = [];
  const partialNew = oldHeader === "--- /dev/null" && oldCount > 0;
  const partialDeleted = newHeader === "+++ /dev/null" && newCount > 0;
  if (partialNew) oldHeader = `--- ${aPath}`;
  if (partialDeleted) newHeader = `+++ ${bPath}`;
  if (oldHeader === "--- /dev/null") modeHeaders.push(file.newFileMode || "new file mode 100644");
  if (newHeader === "+++ /dev/null" && file.deletedFileMode) modeHeaders.push(file.deletedFileMode);
  const oldStart = oldCount === 0 ? 0 : (hunk.oldStart || 1);
  const newStart = newCount === 0 ? 0 : (hunk.newStart || 1);
  return [`diff --git ${aPath} ${bPath}`, ...modeHeaders, oldHeader, newHeader,
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...outLines, ""].join("\n");
}

// Parse all content cheaply. Highlight only visible chunks, outside native layout callbacks.
export function parseDiff(lines, fallbackPath = "") {
  const parser = new DiffParser(fallbackPath);
  parser.append(lines, true);
  return parser.rows;
}
