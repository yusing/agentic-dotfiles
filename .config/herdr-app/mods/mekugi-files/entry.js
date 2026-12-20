// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView, VirtualListScrollHandle, v_virtual_list, Scrollbar } from "gpui-base";
import { spaces, panes, focused, layout, exec, readTextFile, watchFolder, theme, settings, window } from "herdr";
import { panelReads, superseded } from "../../lib/repository.js";
import { sidePanelShows } from "../../lib/layout.js";
import { syntax, expandTabs, languageFor } from "../../lib/syntax.js";
import { syntaxColors, tab, button, iconButton, icon, text, panel, message, skeleton } from "../../lib/ui.js";
// Material file icons as 2code shows them; the build bundles the lookup and the
// SVGs load from the 2code mod's folder.
import { fileIcon } from "../2code/lib/fileIcons.js";


function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
// The personal layout's side panel stack shows this copy as its "files" child.
const shown = () => sidePanelShows(layout(), "files");
const PER_FOLDER = 500, TOTAL = 5000;
// Minimum quiet time after a refresh before folder events start another one.
const WATCH_GAP = 2000;
const ROW = 24;
// Git reads that write nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
// Untracked and added files green, deleted and conflicted red, modified blue.
const markColor = (mark, t) => mark === "U" || mark === "A" ? t.ansi2 : mark === "D" || mark === "C" ? t.ansi1 : t.ansi4;

async function directory(path, on, read) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await read("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await read("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.lineScroll = VirtualListScrollHandle.new();
    this.reads = panelReads(exec, 3);
    this.saved = new Map(); this.refreshed = 0;
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.changedFolders = new Set(); this.ignored = new Set();
    this.refresh(cx);
    this.shown = shown();
    // Hidden copies stop rendering, but their timers keep running.
    cx.timer.every(10000, cx => { if (shown()) this.refresh(cx); });
    cx.timer.every(1000, cx => {
      if (!shown()) {
        this.shown = false;
        return;
      }
      if (this.highlight()) cx.notify();
      // Folder events only mark the tree stale. Continuous activity (builds,
      // ignored directories) then refreshes once per gap, not back to back.
      if (this.dirty && !this.loading && Date.now() - this.refreshed >= WATCH_GAP) this.refresh(cx);
    });
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try { while (this.context === context) { await watchFolder(root); if (this.current(context)) this.dirty = true; } }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on, context.read);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.treeRows = null;
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.context?.key) {
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, file: this.file });
      const saved = this.saved.get(next);
      const context = this.context = { key: next, cwd, on };
      context.read = this.reads(() => this.current(context) && shown());
      this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.treeRows = null;
      this.pending = new Set(); this.marks = {}; this.changedFolders = new Set(); this.ignored = new Set();
      this.show(null); this.watched = null; this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    // Listing and Git status wait until the panel shows this copy again.
    if (!cwd || !shown()) return;
    if (this.loading) { this.reloadPending = true; return; }
    const context = this.context;
    this.loading = true; this.dirty = false; this.reloadPending = false;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        const paths = ["", ...this.folders];
        for (let index = 0; index < paths.length; index += 4) {
          if (!this.current(context)) return;
          await Promise.all(paths.slice(index, index + 4).map(path => this.loadFolder(path, context)));
        }
        if (!this.current(context)) return;
        const top = await context.read("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context) || !shown()) return;
        const marks = {}, changedFolders = new Set(), ignored = new Set();
        if (top?.code === 0) {
          const root = top.stdout.trim();
          // Ignored files and folders (folders end with "/"), to dim them.
          const [ignoredList, status] = await Promise.all([
            context.read("git", [...READ, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], { cwd: root, on }).catch(() => null),
            context.read("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null),
          ]);
          if (ignoredList?.code === 0) for (const path of ignoredList.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) ignored.add(`${root}/${path.replace(/\/$/, "")}`);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2), path = `${root}/${entry.slice(3)}`;
            marks[path] = xy === "??" ? "U" : xy.includes("U") || xy === "AA" || xy === "DD" ? "C" : xy.includes("A") ? "A" : xy.includes("D") ? "D" : "M";
            for (let at = path.lastIndexOf("/"); at > root.length; at = path.lastIndexOf("/", at - 1)) changedFolders.add(path.slice(0, at));
          }
        }
        if (!this.current(context) || !shown()) return;
        this.marks = marks; this.changedFolders = changedFolders; this.ignored = ignored; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.current(context) && e !== superseded) this.error = String(e); }
      finally {
        if (this.context === context) {
          if (!shown()) this.shown = false;
          this.loading = false; this.refreshed = Date.now();
          if (this.reloadPending) {
            this.reloadPending = false;
            if (shown()) this.refresh(cx);
          }
        }
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    this.treeRows = null;
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context) && e !== superseded) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.file = path; this.fileError = null;
    this.lines = null; this.lineRows = null; this.highlighted = null; this.visibleLines = null; this.preview = {}; this.markdown = false;
    this.previewMode = "markdown";
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on, preview = this.preview;
    const current = () => this.preview === preview && this.current(context);
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${root}/${path}`, { on });
        if (!current()) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const value = text.slice(0, 400000);
        const lines = value.split("\n"), rows = lines.map(text => ({ text, spans: [{ text, role: "plain" }] }));
        for (const row of rows) expandTabs(row);
        this.lines = lines; this.lineRows = rows; this.previewText = value;
        this.lineWidth = Math.max(400, 70 + rows.reduce((width, row) => Math.max(width, row.columns), 0) * 8);
        this.highlight();
        this.fileError = text.length > value.length ? "File truncated at 400,000 characters" : null;
        if (value.length > 40000) this.fileError = [this.fileError, "Syntax highlighting applied to up to 40,000 characters around the view"].filter(Boolean).join(" · ");
        this.markdown = languageFor(path) === "markdown";
        this.lineScroll.scroll_to_item(0, "start");
      } catch { if (current()) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // Keep whole-line grammar context around the viewport without tokenizing a
  // large file in the native VM. Off-window rows retain literal plain text.
  highlight() {
    if (!this.lineRows) return false;
    const count = this.lines.length, visible = this.visibleLines ?? { start: 0, end: 1 };
    const center = Math.max(0, Math.min(count - 1, Math.floor((visible.start + visible.end - 1) / 2)));
    if (this.highlighted && visible.start >= this.highlighted.start && visible.end <= this.highlighted.end) return false;
    let start = 0, end = count;
    if (this.previewText.length > 40000) {
      start = center; end = center + 1;
      let size = this.lines[center].length;
      let before = true, after = true;
      while (before || after) {
        if (before) {
          if (start > 0 && size + this.lines[start - 1].length + 1 <= 40000) size += this.lines[--start].length + 1;
          else before = false;
        }
        if (after) {
          if (end < count && size + this.lines[end].length + 1 <= 40000) size += this.lines[end++].length + 1;
          else after = false;
        }
      }
    }
    if (this.highlighted?.start === start && this.highlighted.end === end) return false;
    if (this.highlighted) for (let i = this.highlighted.start; i < this.highlighted.end; i++) {
      const row = this.lineRows[i]; row.spans = [{ text: row.text, role: "plain" }]; expandTabs(row);
    }
    const rows = this.lineRows.slice(start, end);
    if (rows[0].text.length <= 40000) syntax(rows, this.file);
    for (const row of rows) expandTabs(row);
    this.highlighted = { start, end };
    return true;
  }

  // The visible tree in display order. Elements are built only for the rows on
  // screen; this list is rebuilt only when the entries or expanded folders change.
  flatten(prefix = "", depth = 0, out = []) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push({ path, entry, depth });
      if (entry.dir && this.folders.has(path)) this.flatten(path, depth + 1, out);
    }
    return out;
  }

  isIgnored(abs) {
    if (!this.ignored.size) return false;
    for (let p = abs; p.length > (this.root?.length ?? 0); p = p.slice(0, p.lastIndexOf("/"))) if (this.ignored.has(p)) return true;
    return false;
  }

  row({ path, entry, depth }, t) {
    const open = this.folders.has(path), abs = `${this.root}/${path}`, mark = this.marks[abs];
    const changed = entry.dir && this.changedFolders.has(abs), ink = mark ? markColor(mark, t) : t.muted;
    return h_flex().h(ROW).flex_none().mx(4).pl(4 + depth * 12).pr(6).gap(5).items_center().rounded(4).cursor_default()
      .font_normal().text_size(13).text_color(ink).hover(el => el.bg(t.hover).text_color(mark ? ink : t.foreground))
      .when(this.isIgnored(abs), el => el.opacity(0.5))
      .child(entry.dir ? svg(`mods/mekugi-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(image(fileIcon(path, entry.dir, open, Boolean(settings().dark))).size(15).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(entry.name))
      .when(changed, el => el.child(div().size(6).flex_none().rounded(3).bg(t.ansi4)))
      .when(Boolean(mark), el => el.child(div().w(12).flex_none().text_right().text_size(11).font_semibold().child(mark)));
  }

  treeView(t) {
    const rows = this.treeRows ??= this.flatten();
    const status = this.error || !rows.length
      ? this.loading && !this.error ? skeleton(t) : message(this.error || (this.root ? "No files" : "No folder"), t, { error: Boolean(this.error) }).flex_none() : null;
    return v_flex().flex_1().min_h(0)
      .when(rows.length > 0, el => el.child(div().flex_1().min_h(0).relative().p(4)
        .child(v_virtual_list("files-tree", rows.length, ROW, i => rows[i].path, range => rows.slice(range.start, range.end).map(item => this.row(item, t)))
          .size_full().on_item_click((path, cx) => {
            const item = rows.find(row => row.path === path);
            if (item) item.entry.dir ? this.toggle(path, cx) : this.show(path, cx);
          }))
        .child(Scrollbar.vertical("files-tree").viewport_from_layout().absolute().inset_0())))
      .when(Boolean(status), el => el.child(status))
      .when(this.limited, el => el.child(message("File list limited to 500 entries per folder and 5,000 total", t).flex_none()));
  }

  render(cx) {
    const visible = shown();
    if (visible && (!this.shown || key() !== this.context?.key)) { this.shown = true; this.refresh(cx); }
    const t = theme();
    // No panel header: the tree starts at the top. A previewed file gets a slim
    // row with the way back and its path.
    return panel("files", t)
      .when(Boolean(this.file), el => el.child(h_flex().flex_none().h(36).px(8).gap(6).items_center()
        .child(iconButton("files-back", icon("back"), "Back to files", (_e, cx) => { this.show(null); cx.notify(); }, t, { compact: true }))
        .child(text(this.file ?? "", t, "meta").flex_1().min_w(0).truncate())))
      .when(!this.file, el => el.child(this.treeView(t)))
      .when(Boolean(this.file), el => el.child(this.lines ? this.linePreview(t) : this.fileError
        ? message(this.fileError, t) : skeleton(t)));
  }

  linePreview(t) {
    const colors = syntaxColors(t);
    const copy = (id, label, value) => button(id, label, (_event, cx) => cx.write_to_clipboard(value), t, { variant: "ghost" });
    const markdown = this.markdown && this.previewMode === "markdown";
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().gap(2).items_center().px(8).h(32)
        .when(this.markdown, el => el.children(["markdown", "file"].map(mode => tab(`files-tab-${mode}`, mode === "markdown" ? "Markdown" : "File",
          this.previewMode === mode, (_event, cx) => { this.previewMode = mode; cx.notify(); }, t))))
        .child(div().flex_1())
        .child(copy("files-copy-preview", "Copy preview", this.previewText)))
      .when(Boolean(this.fileError), el => el.child(message(this.fileError, t).flex_none().text_color(t.ansi3)))
      .when(markdown, el => el.child(div().id("files-markdown-scroll").flex_1().min_h(0).overflow_y_scrollbar()
        .child(div().px(14).child(TextView.markdown(`files-markdown-${this.file}`, this.previewText).id("files-markdown")
          .selectable(true).scrollable(false).w_full()))))
      .when(!markdown, el => el.child(div().flex_1().min_h(0).relative()
        .child(div().id("files-lines-x").size_full().overflow_x_scrollbar()
          .child(v_virtual_list("files-lines", this.lines.length, 22, i => String(i), range => {
            this.visibleLines = range;
            return this.lineRows.slice(range.start, range.end).map((row, offset) => {
              const number = range.start + offset + 1;
              return h_flex().w_full().h(22).gap(12).items_center().font_family(settings().font_family).text_size(12)
                .bg(t.background)
                .child(div().w(52).flex_none().text_right().text_color(t.dim).child(String(number)))
                .child(h_flex().flex_none().children(row.spans.map(span => div().flex_none()
                  .text_color(colors[span.role] ?? t.foreground).child(span.text))));
            }); }).track_scroll(this.lineScroll).min_w(this.lineWidth).h_full()))
        .child(Scrollbar.vertical("files-lines").viewport_from_layout().absolute().inset_0())));
  }

  async close() {
    this.context = null;
    this.lineScroll.release();
  }
}
