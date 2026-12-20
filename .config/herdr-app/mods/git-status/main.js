import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Scrollbar, VirtualListScrollHandle, v_virtual_list, h_resizable, resizable_panel } from "gpui-base";
import { exec, readTextFile, watchFolder, theme, settings, spaces, panes, layout, run as herdrRun } from "herdr";
import * as git from "./git.js";
import { fileTree, fileTreeList, WrappedDiff } from "./diff-view.js";
import { parseDiff, decorateChunk, buildHunkPatch } from "./diff.js";
import { panelReads, repositoryFor, spaceLocation, superseded } from "./repository.js";
import { sidePanelShows } from "./layout.js";
import { button as uiButton, iconButton, tab as uiTab, text as uiText, row as uiRow, pill, icon, field, header, panel, surface, message, metrics, skeleton } from "./ui.js";
import { renderModal, renderContextMenu } from "./overlays.js";

// Everything one repository shows. Each repository keeps its own state, so switching
// spaces redraws the last result at once and async work lands in the repository that started it.
function repositoryState(location) {
  return {
    location, data: { files: [], branch: "", head: null },
    branches: [], commits: [], tree: [], rows: [], commitLimit: 100, commitVisibleStart: 0, commitVisibleEnd: 0, diffView: null,
    fileTab: "files", branchTab: "local", collapsed: new Set(),
    aux: [], selectedAux: null, selected: null, selectedRef: null, diffMode: "worktree",
    commitMessage: "", commitBody: "", showCommitBody: false, amend: false,
    focusPanel: "files", filterOpen: false, filterQuery: "",
    diffInteractionMode: "hunk", selectedHunk: 0, cursorLine: null, lineAnchor: null, selectedLines: new Set(),
    operation: null, checkOperation: false,
  };
}

const run = git.batchReads(exec);

// History depends only on HEAD, the inspected ref's target, the remote-tracking tips that
// decide each commit's reachability, and the requested length. Without branches, always reload.
function historyKey(state) {
  if (state.branchError) return null;
  const target = state.selectedRef ? state.branches.find(branch => branch.ref === state.selectedRef)?.hash ?? null : null;
  return JSON.stringify([state.data.head, state.selectedRef, target, state.commitLimit,
    state.branches.filter(branch => branch.remote).map(branch => `${branch.ref} ${branch.hash}`)]);
}

// The view a preview shows. Content refreshes of one view keep its scroll position.
function previewKey(state) {
  const selected = state.selected;
  if (!selected) return "";
  return JSON.stringify(selected.kind === "commit" ? [selected.kind, selected.id] : [selected.kind, selected.path, state.diffMode]);
}

function branchAge(timestamp) {
  if (!timestamp) return "";
  const seconds = Math.max(0, Date.now() / 1000 - timestamp);
  for (const [unit, size] of [["y", 31536000], ["mo", 2592000], ["d", 86400], ["h", 3600], ["m", 60]]) {
    if (seconds >= size) return `${Math.floor(seconds / size)}${unit}`;
  }
  return `${Math.floor(seconds)}s`;
}

function defaultWorktreePath(branchName) {
  const safe = (branchName || "").trim().replace(/^refs\/heads\//, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return safe ? `.worktrees/${safe}` : ".worktrees/";
}

function filterMatch(query, ...values) {
  if (!query) return true;
  const needle = query.toLowerCase();
  return values.some(value => value && String(value).toLowerCase().includes(needle));
}

export default class GitPanel extends View {
  init(_props, cx) {
    this.repositories = new Map(); this.states = new Map(); this.state = null; this.message = null;
    // Only automatic reads can expire. User actions keep their captured target.
    const reads = panelReads(exec, 3);
    this.read = git.batchReads(reads(location => this.current() &&
      (location === this.repository?.location || location === this.state?.location)));
    this.modal = null; this.contextMenu = null; this.commitDrag = null; this.suppressCommitClick = false;
    this.handle = cx.focus_handle();
    this.fileScroll = VirtualListScrollHandle.new();
    this.commitScroll = VirtualListScrollHandle.new();
    this.input = InputState.new({ placeholder: "Commit summary…" });
    this.input.on("change", (_e, cx) => { if (this.state) this.state.commitMessage = this.input.value(); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });

    this.bodyInput = TextareaState.new({ placeholder: "Commit body (optional, Ctrl/Cmd+Enter to commit)…", rows: 3 });
    this.bodyInput.on("change", (_e, cx) => { if (this.state) this.state.commitBody = this.bodyInput.value(); cx.notify(); });
    this.bodyInput.on("submit", (e, cx) => { if (e?.secondary) this.commit(cx); });
    this.bodyInput.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.bodyInput.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });

    this.filterInput = InputState.new({ placeholder: "Filter…" });
    this.filterInput.on("change", (_e, cx) => {
      if (this.state) this.state.filterQuery = this.filterInput.value();
      cx.notify();
    });
    this.filterInput.on("submit", (_e, cx) => {
      this.typing = false;
      this.handle.focus();
      cx.notify();
    });
    this.filterInput.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.filterInput.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });

    this.modalInput = InputState.new({ placeholder: "" });
    this.modalInput.on("change", (_e, cx) => { if (this.modal) { this.modal.error = null; this.modal.onPrimaryChange?.(this.modalInput.value(), this.modalSecondInput); } cx.notify(); });
    this.modalInput.on("submit", (_e, cx) => { if (this.modal && !this.modal.bodyLabel) this.confirmModal(cx); });
    this.modalInput.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.modalInput.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });

    this.modalSecondInput = InputState.new({ placeholder: "" });
    this.modalSecondInput.on("change", (_e, cx) => { if (this.modal) { this.modal.error = null; this.modal.onSecondaryChange?.(this.modalSecondInput.value()); } cx.notify(); });
    this.modalSecondInput.on("submit", (_e, cx) => { if (this.modal) this.confirmModal(cx); });
    this.modalSecondInput.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.modalSecondInput.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });

    this.modalBody = TextareaState.new({ placeholder: "Optional body…", rows: 4 });
    this.modalBody.on("change", (_e, cx) => { if (this.modal) this.modal.error = null; cx.notify(); });
    this.modalBody.on("submit", (e, cx) => { if (e?.secondary && this.modal) this.confirmModal(cx); });
    this.modalBody.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.modalBody.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });

    // Hidden panels and other repositories wait until they are shown again.
    cx.timer.every(10000, (cx) => {
      if (!this.current()) return;
      if (!this.state) this.sync(cx);
      // A refresh slower than this period must not queue another behind itself.
      else if (!this.state.loading) this.refresh(cx);
    });
    // A change after a quiet tick refreshes at once. Changes that keep arriving (builds,
    // ignored directories, a home-directory repository) back off from the measured
    // refresh cost, doubling per consecutive refresh up to the periodic refresh.
    cx.timer.every(1000, (cx) => {
      const state = this.state;
      if (!this.current() || !state) return;
      if (!state.filesDirty) { state.watchStreak = 0; return; }
      if (state.loading || state.busy) return;
      const streak = state.watchStreak ?? 0;
      const gap = Math.min(10000, Math.max(2000, 4 * Math.max(state.refreshCost ?? 0, state.previewCost ?? 0)) * 2 ** (streak - 1));
      if (streak && Date.now() - state.refreshedAt < gap) return;
      state.filesDirty = false; state.watchStreak = streak + 1; this.refresh(cx);
    });
    // The native list exposes its visible range during layout, but no range-change event.
    // Poll only this demand flag; idle ticks neither redraw nor run Git.
    cx.timer.every(250, (cx) => {
      const state = this.state;
      if (!this.shown) return;
      if (!state?.moreCommits || state.filterQuery || state.commitsLoading || state.commitVisibleEnd < state.commits.length - 20) {
        // Hidden copies get no render. Remember the hide for the next paint
        // without scanning spaces and terminal folders on every idle tick.
        this.shown = sidePanelShows(layout(), "changes");
        return;
      }
      if (!this.current(state)) return;
      state.commitLimit += 100; this.loadCommits(cx); cx.notify();
    });
  }

  // Hidden copies stop rendering while their timers keep running.
  current(state = this.state) {
    if (state !== this.state || !this.shown) return false;
    this.shown = sidePanelShows(layout(), "changes") &&
      this.repository.matches(spaces().find(space => space.active), panes());
    return this.shown;
  }

  sync(cx) {
    if (!sidePanelShows(layout(), "changes")) { this.shown = false; return; }
    const location = spaceLocation(spaces().find(space => space.active), panes());
    const repository = repositoryFor(this.repositories, location);
    const shown = this.shown && this.repository === repository;
    this.repository = repository; this.shown = true;
    if (location.cwd && !repository.pending && Date.now() >= repository.next &&
        (!repository.checked || repository.error || !shown)) {
      cx.spawn(async (cx) => {
        const root = repository.root;
        await repository.refresh(this.read, Date.now());
        if (this.repository === repository && (repository.root !== root || !repository.root)) cx.notify();
      });
    }
    if (!repository.root) {
      this.state = null;
      this.message = repository.error || (repository.checked || !location.cwd ? "This folder is not a Git repository." : null);
      return;
    }
    const stateKey = JSON.stringify([location.on, repository.root]);
    let state = this.states.get(stateKey);
    if (!state) this.states.set(stateKey, state = repositoryState({ cwd: repository.root, on: location.on }));
    if (state === this.state && shown) return;
    // Reopening a repository returns to its current checkout, not an old branch inspection.
    if (state.selectedRef) {
      state.selectedRef = null; state.commits = []; state.moreCommits = false; state.commitLimit = 100;
    }
    if (state !== this.state) {
      this.state = state;
      this.modal = null; this.contextMenu = null; this.commitDrag = null;
      cx.spawn(async () => {
        if (this.state !== state) return;
        if (this.input.value() !== state.commitMessage) this.input.set_value(state.commitMessage);
        if (this.bodyInput.value() !== state.commitBody) this.bodyInput.set_value(state.commitBody);
        if (this.filterInput.value() !== state.filterQuery) this.filterInput.set_value(state.filterQuery);
      });
    }
    this.refresh(cx);
  }

  watch(cx) {
    const state = this.state;
    if (state.location.on || state.watched) return;
    const folder = state.location.cwd;
    state.watched = folder;
    cx.spawn(async (cx) => {
      try {
        for (;;) { await watchFolder(folder); state.filesDirty = true; }
      } catch { state.watched = null; }
    });
  }

  refresh(cx) {
    const state = this.state;
    if (!state) return;
    if (state.loading || state.busy) { state.refreshAgain = true; return; }
    state.loading = true;
    const started = Date.now();
    cx.spawn(async (cx) => {
      try {
        const [status, refs] = await Promise.allSettled([
          git.status(this.read, state.location), git.branches(this.read, state.location),
        ]);
        if (!this.current(state)) return;
        if (status.status === "rejected") throw status.reason;
        if (refs.reason === superseded) return;
        const checkoutChanged = state.data.head !== status.value.head || state.data.branch !== status.value.branch;
        state.data = status.value;
        state.tree = fileTree(state.data.files, state.collapsed);
        state.error = null;
        if (refs.status === "fulfilled") {
          state.branches = refs.value; state.branchError = null;
        } else state.branchError = String(refs.reason);
        const hasUnmerged = state.data.files.some(file => file.index === "U" || file.worktree === "U");
        const isDetached = refs.status === "fulfilled" && state.branches.length > 0 && !state.branches.some(branch => branch.current);
        if (hasUnmerged || isDetached || state.operation || state.checkOperation) {
          const operation = await git.operation(this.read, state.location).catch(() => null);
          if (!this.current(state)) return;
          state.checkOperation = false;
          state.operation = operation;
        } else {
          state.operation = null;
        }
        // A rebase can leave the inspected backup ref intact while replacing HEAD.
        if (state.selectedRef && (checkoutChanged || (refs.status === "fulfilled" && !state.branches.some(branch => branch.ref === state.selectedRef)))) {
          state.selectedRef = null; state.commits = []; state.moreCommits = false; state.commitLimit = 100;
        }
        if (historyKey(state) === null || historyKey(state) !== state.commitKey) this.loadCommits(cx, state);
        if (state.selected && state.selected.kind !== "commit" && !this.selectionFiles(state).length) {
          state.selected = null; state.previewToken = (state.previewToken ?? 0) + 1; state.previewLoading = false; state.previewError = null;
        }
        if (!state.selected && state.data.files.length) {
          state.selected = { kind: "directory", path: "." };
          state.diffMode = "worktree";
        }
        if (state.selected && state.selected.kind !== "commit") {
          const selected = this.selectionFiles(state);
          if (state.diffMode === "staged" && !selected.some(file => !file.untracked && file.index !== " ")) state.diffMode = "worktree";
          if (state.diffMode === "worktree" && !selected.some(file => file.untracked || file.worktree !== " ")) state.diffMode = "staged";
          this.loadPreview(cx, state);
        } else if (state.selected && (state.previewError || previewKey(state) !== state.diffKey)) this.loadPreview(cx, state);
        else if (!state.selected) await this.setLines([], cx, state);
        if (!this.current(state)) return;
        this.watch(cx);
        if (state.fileTab !== "files") this.loadAux(cx, state);
      } catch (error) { if (error !== superseded) state.error = String(error); }
      finally {
        state.loading = false;
        state.refreshedAt = Date.now(); state.refreshCost = state.refreshedAt - started;
        if (state.refreshAgain) { state.refreshAgain = false; if (this.current(state)) this.refresh(cx); }
        cx.notify();
      }
    });
  }

  loadCommits(cx, state = this.state) {
    const ref = state.selectedRef, limit = state.commitLimit;
    const token = state.commitToken = (state.commitToken ?? 0) + 1;
    state.commitsLoading = true; state.commitKey = historyKey(state);
    cx.spawn(async (cx) => {
      try {
        const commits = await git.commits(this.read, state.location, ref, Boolean(state.data.head), limit + 1);
        if (state.commitToken === token) {
          state.moreCommits = commits.length > limit;
          state.commits = commits.slice(0, limit); state.commitError = null;
          if (state.selected?.kind === "commit" && !state.commits.some(c => c.id === state.selected.id)) {
            state.selected = state.commits[0] ? { kind: "commit", id: state.commits[0].id, short: state.commits[0].short } : null;
            if (state.selected && this.current(state)) this.loadPreview(cx, state);
          }
        }
      } catch (error) {
        if (state.commitToken === token) {
          state.commitKey = null;
          if (error !== superseded) { state.commitError = String(error); state.moreCommits = false; }
        }
      }
      finally { if (state.commitToken === token) state.commitsLoading = false; cx.notify(); }
    });
  }

  loadAux(cx, state = this.state) {
    const tab = state.fileTab;
    if (tab === "files") return;
    const token = state.auxToken = (state.auxToken ?? 0) + 1;
    state.auxLoading = true;
    cx.spawn(async (cx) => {
      try {
        const rows = await (tab === "worktrees" ? git.worktrees(this.read, state.location) : git.submodules(this.read, state.location));
        if (state.auxToken === token && state.fileTab === tab) { state.aux = rows; state.selectedAux = rows.find(item => item.path === state.selectedAux?.path) ?? rows[0] ?? null; state.auxError = null; }
      } catch (error) { if (state.auxToken === token && error !== superseded) state.auxError = String(error); }
      finally { if (state.auxToken === token) state.auxLoading = false; cx.notify(); }
    });
  }

  selectFile(path, cx) {
    const state = this.state, file = state.data.files.find(item => item.path === path);
    if (!file) return;
    this.handle.focus();
    state.focusPanel = "files";
    state.selected = { kind: "file", path };
    state.diffMode = file.untracked || file.worktree !== " " ? "worktree" : "staged";
    this.loadPreview(cx); cx.notify();
  }

  selectionFiles(state = this.state) {
    const selected = state.selected;
    if (!selected || selected.kind === "commit") return [];
    return state.data.files.filter(file => selected.kind === "file" ? file.path === selected.path
      : selected.path === "." || file.path.startsWith(selected.path + "/"));
  }

  selectDirectory(path, cx, toggleCollapse = true) {
    const state = this.state;
    if (toggleCollapse && state.selected?.kind === "directory" && state.selected.path === path) {
      if (state.collapsed.has(path)) state.collapsed.delete(path); else state.collapsed.add(path);
      state.tree = fileTree(state.data.files, state.collapsed);
    }
    this.handle.focus();
    state.focusPanel = "files";
    state.selected = { kind: "directory", path };
    state.diffMode = this.selectionFiles().some(file => file.untracked || file.worktree !== " ") ? "worktree" : "staged";
    this.loadPreview(cx); cx.notify();
  }

  selectCommit(item, cx) {
    const state = this.state;
    this.handle.focus();
    state.focusPanel = "commits";
    state.fileTab = "files";
    state.selected = { kind: "commit", id: item.id, short: item.short };
    this.loadPreview(cx); cx.notify();
  }

  selectBranch(branch, cx) {
    const state = this.state;
    this.handle.focus();
    state.focusPanel = "branches";
    state.selectedRef = branch.ref;
    state.commitLimit = 100;
    state.commits = [];
    state.moreCommits = false;
    state.commitError = null;
    this.loadCommits(cx);
    cx.notify();
  }

  hunks(state = this.state) {
    return (state?.rows ?? []).filter(row => row.kind === "hunk");
  }

  diffInteractive(state = this.state) {
    return Boolean(state && state.fileTab === "files" && state.selected && state.selected.kind !== "commit");
  }

  notifyDiff(cx, state = this.state) {
    state?.diffController?.notifyVisible?.(cx);
    cx.notify();
  }

  syncDiffSelection(state) {
    const hunks = this.hunks(state);
    state.selectedLines = new Set();
    state.lineAnchor = null;
    if (!hunks.length) {
      state.selectedHunk = null;
      state.cursorLine = null;
      return;
    }
    if (state.selectedHunk == null || state.selectedHunk >= hunks.length) state.selectedHunk = 0;
    const hunk = hunks[state.selectedHunk];
    const firstChange = hunk.lines?.find(line => line.kind === "+" || line.kind === "-") ?? hunk.lines?.[0] ?? null;
    state.cursorLine = firstChange?.position ?? null;
  }

  diffInteraction(state) {
    return {
      active: () => state.focusPanel === "diff",
      mode: () => state.diffInteractionMode,
      canAct: () => this.diffInteractive(state),
      staged: () => state.diffMode === "staged",
      busy: () => Boolean(state.busy),
      selectedHunk: () => state.selectedHunk,
      selectedLines: () => state.selectedLines,
      cursorLine: () => state.cursorLine,
      onSelectHunk: (hunk, cx) => {
        this.handle.focus();
        state.focusPanel = "diff";
        state.selectedHunk = hunk.hunkIndex;
        state.selectedLines.clear();
        state.lineAnchor = null;
        const firstChange = hunk.lines?.find(l => l.kind === "+" || l.kind === "-") ?? hunk.lines?.[0];
        state.cursorLine = firstChange?.position ?? null;
        this.notifyDiff(cx, state);
      },
      onSelectLine: (row, event, cx) => {
        this.handle.focus();
        state.focusPanel = "diff";
        if (row.hunk) state.selectedHunk = row.hunk.hunkIndex;
        state.cursorLine = row.position;
        if (row.kind === "+" || row.kind === "-") {
          state.diffInteractionMode = "line";
          if (event?.modifiers?.shift && state.lineAnchor !== null && row.hunk) {
            const lo = Math.min(state.lineAnchor, row.position), hi = Math.max(state.lineAnchor, row.position);
            state.selectedLines.clear();
            for (const line of row.hunk.lines) {
              if ((line.kind === "+" || line.kind === "-") && line.position >= lo && line.position <= hi) state.selectedLines.add(line.position);
            }
          } else {
            if (state.selectedLines.has(row.position)) state.selectedLines.delete(row.position);
            else state.selectedLines.add(row.position);
            state.lineAnchor = row.position;
          }
        }
        this.notifyDiff(cx, state);
      },
      onStageHunk: (hunk, cx) => this.applyHunk(hunk, "toggle", cx),
      onDiscardHunk: (hunk, cx) => this.confirmDiscardHunk(hunk, cx),
      onHunkContextMenu: (hunk, event, cx) => {
        state.focusPanel = "diff";
        state.selectedHunk = hunk.hunkIndex;
        const staged = state.diffMode === "staged";
        this.openContextMenu(event, [
          { label: staged ? "Unstage hunk" : "Stage hunk", shortcut: "Space", disabled: Boolean(state.busy), action: cx => this.applyHunk(hunk, "toggle", cx) },
          !staged ? { label: "Discard hunk…", shortcut: "d", danger: true, disabled: Boolean(state.busy), action: cx => this.confirmDiscardHunk(hunk, cx) } : null,
          { separator: true },
          { label: state.diffInteractionMode === "hunk" ? "Switch to Line mode" : "Switch to Hunk mode", shortcut: "v", action: cx => {
            state.diffInteractionMode = state.diffInteractionMode === "hunk" ? "line" : "hunk";
            state.selectedLines.clear();
            this.notifyDiff(cx, state);
          } },
        ], cx);
      },
      onLineContextMenu: (row, event, cx) => {
        state.focusPanel = "diff";
        if (row.hunk) state.selectedHunk = row.hunk.hunkIndex;
        state.cursorLine = row.position;
        const staged = state.diffMode === "staged";
        const isChange = row.kind === "+" || row.kind === "-";
        if (isChange && !state.selectedLines.has(row.position)) {
          state.diffInteractionMode = "line";
          state.selectedLines.clear();
          state.selectedLines.add(row.position);
          state.lineAnchor = row.position;
        }
        const count = state.selectedLines.size;
        this.openContextMenu(event, [
          count > 0 ? { label: `${staged ? "Unstage" : "Stage"} ${count} line${count === 1 ? "" : "s"}`, shortcut: "Space", disabled: Boolean(state.busy), action: cx => this.applySelectedLines("toggle", cx) } : null,
          count > 0 && !staged ? { label: `Discard ${count} line${count === 1 ? "" : "s"}…`, shortcut: "d", danger: true, disabled: Boolean(state.busy), action: cx => this.applySelectedLines("discard", cx) } : null,
          count > 0 ? { separator: true } : null,
          row.hunk ? { label: staged ? "Unstage hunk" : "Stage hunk", disabled: Boolean(state.busy), action: cx => this.applyHunk(row.hunk, "toggle", cx) } : null,
          row.hunk && !staged ? { label: "Discard hunk…", danger: true, disabled: Boolean(state.busy), action: cx => this.confirmDiscardHunk(row.hunk, cx) } : null,
        ], cx);
      },
    };
  }

  applyHunk(hunk, mode, cx) {
    const state = this.state;
    if (!state || !hunk || !this.diffInteractive(state)) return;
    const staged = state.diffMode === "staged";
    const reverse = mode === "discard" || staged;
    const patch = buildHunkPatch(hunk, { selectedLineIndices: null, reverse });
    if (!patch) return;
    this.act(async () => {
      if (mode === "discard") await git.discardPatch(run, state.location, patch);
      else if (staged) await git.unstagePatch(run, state.location, patch);
      else await git.stagePatch(run, state.location, patch);
    }, cx);
  }

  selectedLinePatches(state, reverse) {
    const picked = new Set(state.selectedLines);
    if (!picked.size && state.cursorLine !== null) {
      const row = state.rows[state.cursorLine];
      if (row && (row.kind === "+" || row.kind === "-")) picked.add(row.position);
    }
    if (!picked.size) return [];
    const byHunk = new Map();
    for (const pos of picked) {
      const row = state.rows[pos];
      if (!row?.hunk || (row.kind !== "+" && row.kind !== "-")) continue;
      let set = byHunk.get(row.hunk);
      if (!set) byHunk.set(row.hunk, set = new Set());
      set.add(row.hunkLineIndex);
    }
    // Apply from bottom hunk to top hunk so earlier line numbers stay valid across multiple hunks.
    const entries = [...byHunk.entries()].sort((a, b) => b[0].hunkIndex - a[0].hunkIndex);
    const patches = [];
    for (const [hunk, indices] of entries) {
      const patch = buildHunkPatch(hunk, { selectedLineIndices: indices, reverse });
      if (patch) patches.push({ hunk, patch, count: indices.size });
    }
    return patches;
  }

  applySelectedLines(mode, cx) {
    const state = this.state;
    if (!state || !this.diffInteractive(state)) return;
    const staged = state.diffMode === "staged";
    const reverse = mode === "discard" || staged;
    const patches = this.selectedLinePatches(state, reverse);
    if (!patches.length) return;
    if (mode === "discard") {
      const total = patches.reduce((sum, item) => sum + item.count, 0);
      const file = patches[0].hunk.file.path;
      this.openModal({
        kind: "confirm",
        title: `Discard ${total} line${total === 1 ? "" : "s"}?`,
        description: `Permanently revert ${total} selected line${total === 1 ? "" : "s"} in ${file}. This cannot be undone.`,
        confirmLabel: "Discard lines",
        danger: true,
        onConfirm: () => this.act(async () => {
          for (const { patch } of patches) await git.discardPatch(run, state.location, patch);
          state.selectedLines.clear();
        }, cx),
      }, cx);
      return;
    }
    this.act(async () => {
      for (const { patch } of patches) {
        if (staged) await git.unstagePatch(run, state.location, patch);
        else await git.stagePatch(run, state.location, patch);
      }
      state.selectedLines.clear();
    }, cx);
  }

  confirmDiscardHunk(hunk, cx) {
    if (!hunk?.file) return;
    this.openModal({
      kind: "confirm",
      title: "Discard hunk?",
      description: `Permanently discard this hunk in ${hunk.file.path} (${hunk.text}). This cannot be undone.`,
      confirmLabel: "Discard hunk",
      danger: true,
      onConfirm: () => this.applyHunk(hunk, "discard", cx),
    }, cx);
  }

  loadPreview(cx, state = this.state) {
    const selected = state.selected;
    const files = this.selectionFiles(state);
    if (!selected || (selected.kind !== "commit" && !files.length)) return;
    const key = previewKey(state);
    // Keep only the latest demand behind a slow read. Tokens also fence a read
    // when selection changes before its replacement can start.
    if (state.previewRunning) {
      if (key !== state.previewRunningKey) state.previewToken = (state.previewToken ?? 0) + 1;
      state.previewAgain = true; return;
    }
    const token = state.previewToken = (state.previewToken ?? 0) + 1, staged = state.diffMode === "staged";
    if (selected.kind === "commit" && key === state.diffKey && !state.previewError) return;
    state.previewRunning = true; state.previewRunningKey = key;
    state.previewLoading = true; state.previewError = null;
    cx.spawn(async (cx) => {
      try {
        const started = Date.now();
        const result = await git.preview(this.read, readTextFile, state.location, selected, files, staged,
          key === state.previewDigestKey ? state.previewDigest : null,
          () => { if (!this.current(state)) throw superseded; });
        state.previewCost = Date.now() - started;
        if (state.previewToken === token && this.current(state)) {
          if (result.text !== undefined) await this.setLines(result.text.replace(/\n$/, "").split("\n"), cx, state);
          // Publish the validator only with the content it actually describes.
          if (state.previewToken === token) { state.previewDigest = result.digest; state.previewDigestKey = key; state.previewError = result.warning ?? null; }
        }
      } catch (error) {
        if (state.previewToken === token && error !== superseded) state.previewError = `${error}${state.previewLabel ? ` · Showing cached preview: ${state.previewLabel}` : ""}`;
      }
      finally {
        state.previewRunning = false; state.previewLoading = false;
        if (state.previewAgain) { state.previewAgain = false; if (this.current(state)) this.loadPreview(cx, state); }
        cx.notify();
      }
    });
  }

  async setLines(lines, cx, state = this.state) {
    const key = previewKey(state);
    if (key !== state.diffKey || state.diffLines?.length !== lines.length || lines.some((line, i) => line !== state.diffLines[i])) {
      const limited = lines.map(line => line.length > 4000 ? `${line.slice(0, 4000)}… (line truncated)` : line);
      const rows = parseDiff(limited, state.selected?.path);
      const chunks = rows.flatMap(row => row.chunks ?? []);
      let offset = 0;
      if (state.selected?.kind === "commit") {
        const files = rows.filter(row => row.kind === "file");
        const scale = files.reduce((max, file) => Math.max(max, file.add + file.del), 1);
        const summaries = files.map(file => ({ kind: "summary", path: file.path, text: file.path, add: file.add, del: file.del, height: 22, scale }));
        const added = files.reduce((sum, file) => sum + file.add, 0), removed = files.reduce((sum, file) => sum + file.del, 0);
        summaries.push({ kind: "meta", text: `${files.length} file${files.length === 1 ? "" : "s"} changed, ${added} insertion${added === 1 ? "" : "s"}(+), ${removed} deletion${removed === 1 ? "" : "s"}(-)`, height: 22 });
        const firstFile = rows.findIndex(row => row.kind === "file");
        rows.splice(firstFile < 0 ? rows.length : firstFile, 0, ...summaries);
        // Every hunk follows the first file row, so its chunks shift by the summaries.
        offset = summaries.length;
      }
      // Another view starts at the top; replacing the same view's content keeps its place.
      const top = key !== state.diffKey;
      // Highlight what the swap shows first, so it never paints those rows plain.
      const shown = !top && state.diffRange ? state.diffRange : { start: 0, end: 120 }, deadline = Date.now() + 8;
      for (const chunk of chunks) {
        if (Date.now() >= deadline) break;
        if (chunk.start + offset < shown.end && chunk.end + offset > shown.start) decorateChunk(chunk);
      }
      state.rows = rows; state.diffChunks = chunks; state.diffOffset = offset; state.diffRange = null;
      this.syncDiffSelection(state);
      if (!state.diffScroll) state.diffScroll = VirtualListScrollHandle.new();
      const previous = state.diffController, controller = state.diffController = {};
      const interaction = this.diffInteraction(state);
      const props = { rows, scroll: state.diffScroll, controller, interaction,
        onRange: range => { if (state.rows === rows) state.diffRange = range; },
        invalidate: cx => cx.notify(state.diffView) };
      // The mounted viewer keeps the shown diff until the replacement is measured
      // and scrolls to the top as it swaps. One whose native init is still
      // pending has no replace yet; its queued props carry the latest rows.
      if (previous?.replace) previous.replace(props, cx, top);
      else {
        if (top) state.diffScroll.scroll_to_item(0);
        if (state.diffView) state.diffView.set_props({ ...props, cx });
        else state.diffView = cx.new(WrappedDiff, props);
      }
      state.diffKey = key; state.diffLines = lines;
      state.previewLabel = state.selected?.path ?? state.selected?.short ?? state.selected?.id ?? null;
    }
    await this.decorate(cx, state);
  }

  // Rows beyond the first screen paint as plain text first. Highlighting then fills in by short time slices,
  // visible chunks first, and stops when a newer preview supersedes these rows.
  // An identical preview resumes where a superseded one stopped.
  async decorate(cx, state) {
    const { rows, diffChunks: chunks, diffOffset: offset, diffController: controller } = state;
    const token = state.previewToken;
    let next = 0;
    for (;;) {
      await cx.sleep(0);
      if (token !== state.previewToken || rows !== state.rows) return;
      const range = state.diffRange, changed = [], deadline = Date.now() + 8;
      const visible = range ? chunks.filter(chunk => !chunk.prepared && chunk.start + offset < range.end && chunk.end + offset > range.start) : [];
      for (const chunk of visible) {
        decorateChunk(chunk); changed.push(...chunk.rows);
        if (Date.now() >= deadline) break;
      }
      while (Date.now() < deadline) {
        while (next < chunks.length && chunks[next].prepared) next++;
        if (next === chunks.length) break;
        decorateChunk(chunks[next]); changed.push(...chunks[next].rows);
      }
      if (!changed.length) return;
      // Native init can follow this task step; its first paint reads the decorated rows.
      controller.refresh?.(cx, changed);
    }
  }

  act(operation, cx, { checkOp = false } = {}) {
    const state = this.state;
    if (!state || state.busy) return;
    state.busy = true; state.actionError = null;
    if (checkOp) state.checkOperation = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await operation(state); }
      catch (error) { state.actionError = String(error); if (checkOp) state.checkOperation = true; }
      finally {
        this.suppressCommitClick = false;
        state.busy = false; state.refreshAgain = false;
        if (this.current(state)) this.refresh(cx);
        cx.notify();
      }
    });
  }

  commit(cx) {
    const state = this.state;
    if (!state) return;
    const subject = state.commitMessage.trim(), body = state.commitBody.trim();
    const hasStaged = state.data.files.some(file => !file.untracked && file.index !== " ");
    if (state.amend) {
      if (!state.data.head) return;
      if (!subject && !hasStaged) return;
    } else if (!subject || !hasStaged) return;
    this.act(async () => {
      await git.commit(run, state.location, subject, { body, amend: state.amend });
      state.commitMessage = "";
      state.commitBody = "";
      state.amend = false;
      state.showCommitBody = false;
      if (this.state === state) {
        this.input.set_value("");
        this.bodyInput.set_value("");
      }
    }, cx);
  }

  toggleAmend(cx) {
    const state = this.state;
    if (!state?.data.head) return;
    state.amend = !state.amend;
    if (state.amend && !state.commitMessage.trim()) {
      cx.spawn(async (cx) => {
        try {
          const msg = await git.commitMessage(run, state.location, "HEAD");
          if (state.amend && !state.commitMessage.trim()) {
            state.commitMessage = msg.subject;
            state.commitBody = msg.body;
            if (msg.body) state.showCommitBody = true;
            if (this.state === state) {
              this.input.set_value(msg.subject);
              this.bodyInput.set_value(msg.body);
            }
            cx.notify();
          }
        } catch {}
      });
    }
    cx.notify();
  }

  openModal(config, cx) {
    this.contextMenu = null;
    this.modal = { checked: Boolean(config.defaultChecked), choice: config.defaultChoice ?? config.choices?.[0]?.value ?? null, error: null, ...config };
    if (config.inputLabel) {
      this.modalInput.set_value(config.initialValue ?? "");
      this.modalInput.focus();
    } else {
      this.handle.focus();
    }
    if (config.secondLabel) this.modalSecondInput.set_value(config.initialSecond ?? "");
    if (config.bodyLabel) this.modalBody.set_value(config.initialBody ?? "");
    cx.notify();
  }

  closeModal(cx) {
    this.modal = null;
    this.typing = false;
    this.handle.focus();
    cx.notify();
  }

  confirmModal(cx) {
    const modal = this.modal;
    if (!modal) return;
    const primary = modal.inputLabel ? this.modalInput.value().trim() : "";
    const secondary = modal.secondLabel ? this.modalSecondInput.value().trim() : "";
    const body = modal.bodyLabel ? this.modalBody.value() : "";
    if (modal.validate) {
      const error = modal.validate({ primary, secondary, body, checked: modal.checked, choice: modal.choice });
      if (error) { modal.error = error; cx.notify(); return; }
    }
    this.modal = null;
    this.typing = false;
    this.handle.focus();
    modal.onConfirm?.({ primary, secondary, body, checked: modal.checked, choice: modal.choice }, cx);
    cx.notify();
  }

  confirmDiscardSelection(cx, files = this.selectionFiles(), path = this.state?.selected?.path, includeStaged = false) {
    const state = this.state;
    if (!state || !files.length || !path) return;
    const untracked = files.filter(f => f.untracked).length;
    const tracked = files.filter(f => !f.untracked && (includeStaged ? (f.worktree !== " " || f.index !== " ") : f.worktree !== " ")).length;
    if (!untracked && !tracked) return;
    const targetName = path === "." ? "all changes" : path;
    const parts = [];
    if (tracked) parts.push(`revert ${tracked} tracked file${tracked === 1 ? "" : "s"}`);
    if (untracked) parts.push(`delete ${untracked} untracked file${untracked === 1 ? "" : "s"}`);
    const hasStaged = files.some(f => !f.untracked && f.index !== " ");
    this.openModal({
      kind: "confirm",
      title: `Discard ${targetName}?`,
      description: `This will ${parts.join(" and ")}. This cannot be undone.`,
      checkboxLabel: hasStaged ? "Also discard staged index changes" : null,
      defaultChecked: includeStaged,
      confirmLabel: "Discard",
      danger: true,
      onConfirm: ({ checked }) => this.act(() => git.discard(run, state.location, files, path, { includeStaged: checked, hasHead: Boolean(state.data.head) }), cx),
    }, cx);
  }

  syncRemote(mode, cx) {
    const state = this.state;
    if (!state || state.busy) return;
    if (mode === "force-push") {
      this.openModal({
        kind: "confirm",
        title: `Force push ${state.data.branch}?`,
        description: "Runs `git push --force-with-lease`. Remote history on the upstream branch will be overwritten if no new commits arrived.",
        confirmLabel: "Force push",
        danger: true,
        onConfirm: () => {
          state.syncing = "Force pushing…";
          this.act(async () => {
            try { await git.push(run, state.location, { forceWithLease: true }); }
            finally { state.syncing = null; }
          }, cx);
        },
      }, cx);
      return;
    }
    state.syncing = mode === "push" ? "Pushing…" : mode === "fetch" ? "Fetching…" : "Pulling…";
    this.act(async () => {
      try {
        if (mode === "push") await git.push(run, state.location);
        else if (mode === "fetch") await git.fetchAll(run, state.location);
        else await git.pull(run, state.location);
      } finally { state.syncing = null; }
    }, cx);
  }

  promptCreateBranch(cx, startPoint = null) {
    const state = this.state;
    if (!state) return;
    this.openModal({
      kind: "prompt",
      title: "Create branch",
      description: startPoint ? `Starts from ${startPoint} and switches to the new branch.` : `Starts from ${state.data.branch} and switches to the new branch.`,
      inputLabel: "Branch name",
      initialValue: "",
      confirmLabel: "Create",
      validate: ({ primary }) => !primary ? "Enter a branch name." : /\s/.test(primary) ? "Branch name cannot contain spaces." : null,
      onConfirm: ({ primary }) => this.act(() => git.createBranch(run, state.location, primary, startPoint), cx),
    }, cx);
  }

  promptRenameBranch(branch, cx) {
    const state = this.state;
    if (!state || !branch || branch.remote) return;
    this.openModal({
      kind: "prompt",
      title: `Rename ${branch.name}`,
      inputLabel: "New branch name",
      initialValue: branch.name,
      confirmLabel: "Rename",
      validate: ({ primary }) => !primary ? "Enter a branch name." : /\s/.test(primary) ? "Branch name cannot contain spaces." : primary === branch.name ? "Enter a different name." : null,
      onConfirm: ({ primary }) => this.act(() => git.renameBranch(run, state.location, branch.name, primary), cx),
    }, cx);
  }

  confirmDeleteBranch(branch, cx) {
    const state = this.state;
    if (!state || !branch || branch.current) return;
    this.openModal({
      kind: "confirm",
      title: `Delete ${branch.remote ? "remote " : ""}branch ${branch.name}?`,
      description: branch.remote
        ? `Deletes ${branch.name} on the remote server. This cannot be undone.`
        : `Deletes local branch ${branch.name}.`,
      checkboxLabel: branch.remote ? null : "Force delete (-D) even if unmerged",
      defaultChecked: false,
      confirmLabel: "Delete branch",
      danger: true,
      onConfirm: ({ checked }) => this.act(async () => {
        await git.deleteBranch(run, state.location, branch, checked);
        if (state.selectedRef === branch.ref) state.selectedRef = null;
      }, cx),
    }, cx);
  }

  confirmMergeBranch(branch, cx) {
    const state = this.state;
    if (!state || !branch || branch.current) return;
    this.openModal({
      kind: "confirm",
      title: `Merge ${branch.name} into ${state.data.branch}?`,
      description: `Runs \`git merge --no-edit ${branch.name}\`.`,
      confirmLabel: "Merge",
      onConfirm: () => this.act(() => git.mergeBranch(run, state.location, branch.name), cx, { checkOp: true }),
    }, cx);
  }

  confirmRebaseBranch(branch, cx) {
    const state = this.state;
    if (!state || !branch || branch.current) return;
    this.openModal({
      kind: "confirm",
      title: `Rebase ${state.data.branch} onto ${branch.name}?`,
      description: `Replays commits from ${state.data.branch} on top of ${branch.name}.`,
      confirmLabel: "Rebase",
      onConfirm: () => this.act(() => git.rebaseBranch(run, state.location, branch.name), cx, { checkOp: true }),
    }, cx);
  }

  promptUpstream(branch, cx) {
    const state = this.state;
    if (!state || !branch || branch.remote) return;
    const currentUpstream = branch.upstream.replace(/^refs\/remotes\//, "");
    const suggested = currentUpstream || (state.branches.find(b => b.remote && b.name.endsWith(`/${branch.name}`))?.name ?? `origin/${branch.name}`);
    this.openModal({
      kind: "prompt",
      title: `Upstream for ${branch.name}`,
      description: "Leave empty to unset upstream tracking.",
      inputLabel: "Remote branch (e.g. origin/main)",
      initialValue: suggested,
      confirmLabel: "Save upstream",
      onConfirm: ({ primary }) => this.act(() => git.setUpstream(run, state.location, branch.name, primary), cx),
    }, cx);
  }

  promptRewordCommit(commit, cx) {
    const state = this.state;
    if (!state || !commit) return;
    const isHead = state.commits[0]?.id === commit.id && this.isOnCurrentBranch(state);
    cx.spawn(async (cx) => {
      let msg = { subject: commit.subject, body: "" };
      try { msg = await git.commitMessage(run, state.location, commit.id); } catch {}
      this.openModal({
        kind: "prompt",
        title: `Reword ${commit.short}`,
        inputLabel: "Summary",
        initialValue: msg.subject,
        bodyLabel: "Body",
        initialBody: msg.body,
        confirmLabel: "Reword",
        validate: ({ primary }) => !primary ? "Commit summary cannot be empty." : null,
        onConfirm: ({ primary, body }) => this.act(() => git.rewordCommit(run, state.location, commit.id, primary, body, isHead), cx, { checkOp: !isHead }),
      }, cx);
    });
  }

  confirmDropCommit(commit, cx) {
    const state = this.state;
    if (!state || !commit) return;
    this.openModal({
      kind: "confirm",
      title: `Drop commit ${commit.short}?`,
      description: `"${commit.subject}" will be removed from branch history via interactive rebase.`,
      confirmLabel: "Drop commit",
      danger: true,
      onConfirm: () => this.act(() => git.dropCommit(run, state.location, commit.id), cx, { checkOp: true }),
    }, cx);
  }

  confirmSquashCommit(commit, mode, cx) {
    const state = this.state;
    if (!state || !commit) return;
    const idx = state.commits.findIndex(c => c.id === commit.id);
    const parent = idx >= 0 ? state.commits[idx + 1] : null;
    if (!parent) { state.actionError = "Cannot squash or fixup the oldest commit."; cx.notify(); return; }
    const label = mode === "squash" ? "Squash" : "Fixup";
    this.openModal({
      kind: "confirm",
      title: `${label} ${commit.short} into ${parent.short}?`,
      description: mode === "squash"
        ? `Combines "${commit.subject}" and "${parent.subject}" messages into one commit.`
        : `Folds "${commit.subject}" into "${parent.subject}" and discards its message.`,
      confirmLabel: label,
      onConfirm: () => this.act(() => git.squashCommit(run, state.location, commit.id, parent.id, mode), cx, { checkOp: true }),
    }, cx);
  }

  confirmRevertCommit(commit, cx) {
    const state = this.state;
    if (!state || !commit) return;
    this.openModal({
      kind: "confirm",
      title: `Revert ${commit.short}?`,
      description: `Creates a new commit that undoes "${commit.subject}".`,
      confirmLabel: "Revert",
      onConfirm: () => this.act(() => git.revertCommit(run, state.location, commit.id), cx, { checkOp: true }),
    }, cx);
  }

  promptResetCommit(commit, cx) {
    const state = this.state;
    if (!state || !commit) return;
    this.openModal({
      kind: "confirm",
      title: `Reset ${state.data.branch} to ${commit.short}?`,
      description: `"${commit.subject}"`,
      defaultChoice: "mixed",
      choices: [
        { value: "soft", label: "Soft reset (--soft)", detail: "Keep staged and working tree changes" },
        { value: "mixed", label: "Mixed reset (--mixed)", detail: "Unstage changes, keep working tree" },
        { value: "hard", label: "Hard reset (--hard)", detail: "Discard all staged and working tree changes", danger: true },
      ],
      confirmLabel: "Reset",
      danger: true,
      onConfirm: ({ choice }) => this.act(() => git.resetTo(run, state.location, commit.id, choice || "mixed"), cx),
    }, cx);
  }

  reorderCommit(fromIndex, toIndex, cx) {
    const state = this.state;
    if (!state || state.busy || !this.isOnCurrentBranch(state)) return;
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= state.commits.length || toIndex >= state.commits.length) return;
    const ids = state.commits.map(c => c.id);
    this.act(() => git.reorderCommits(run, state.location, ids, fromIndex, toIndex), cx, { checkOp: true });
  }

  promptCreateWorktree(cx) {
    const state = this.state;
    if (!state) return;
    let pathTouched = false;
    this.openModal({
      kind: "prompt",
      title: "New worktree",
      description: "Creates a linked Git worktree. Default location follows ./.worktrees/<branch>.",
      inputLabel: "Branch name",
      initialValue: "",
      secondLabel: "Worktree path",
      initialSecond: ".worktrees/",
      checkboxLabel: "Create new branch (-b)",
      defaultChecked: true,
      confirmLabel: "Create worktree",
      onPrimaryChange: (value, secondInput) => {
        if (!pathTouched) secondInput.set_value(defaultWorktreePath(value));
      },
      onSecondaryChange: () => { pathTouched = true; },
      validate: ({ primary, secondary, checked }) => {
        if (!secondary || secondary === ".worktrees/") return "Enter a worktree path.";
        if (checked && !primary) return "Enter a new branch name.";
        return null;
      },
      onConfirm: ({ primary, secondary, checked }) => this.act(async () => {
        await git.addWorktree(run, state.location, secondary, primary, checked);
        state.fileTab = "worktrees";
      }, cx),
    }, cx);
  }

  confirmRemoveWorktree(item, cx) {
    const state = this.state;
    if (!state || !item || item.main || item.current) return;
    this.openModal({
      kind: "confirm",
      title: `Remove worktree ${item.name}?`,
      description: `Removes linked worktree at ${item.path}.`,
      checkboxLabel: "Force remove (--force) even if dirty",
      defaultChecked: false,
      confirmLabel: "Remove worktree",
      danger: true,
      onConfirm: ({ checked }) => this.act(() => git.removeWorktree(run, state.location, item.path, checked), cx),
    }, cx);
  }

  openWorktreeSpace(item) {
    const state = this.state;
    if (!state || !item?.path) return;
    const machine = state.location.on ?? null;
    const existing = spaces().find(s => s.folder === item.path && (s.machine ?? null) === machine);
    if (existing) herdrRun("space.select", { id: existing.id });
    else herdrRun("space.new", { name: item.name, folder: item.path, machine: machine ?? "" });
  }

  isOnCurrentBranch(state = this.state) {
    if (!state) return false;
    if (!state.selectedRef) return true;
    const current = state.branches.find(b => b.current);
    return Boolean(current && current.ref === state.selectedRef);
  }

  visibleFilesTree(state) {
    if (!state.filterQuery || state.focusPanel !== "files") return state.tree;
    const filtered = state.data.files.filter(f => filterMatch(state.filterQuery, f.path));
    return fileTree(filtered, state.collapsed);
  }

  openContextMenu(event, items, cx, { fixed = false } = {}) {
    this.contextMenu = {
      x: event?.local_position?.x ?? event?.position?.x ?? 24,
      y: event?.local_position?.y ?? event?.position?.y ?? 24,
      pendingPosition: !fixed,
      maxX: this.panelWidth ?? 720,
      maxY: this.panelHeight ?? this.bodyHeight ?? 680,
      items: items.filter(Boolean),
    };
    cx.notify();
  }

  moveDiffSelection(delta, extend, cx) {
    const state = this.state;
    if (!state || !this.diffInteractive(state)) return;
    const hunks = this.hunks(state);
    if (!hunks.length) return;
    if (state.diffInteractionMode === "hunk") {
      const current = state.selectedHunk ?? 0;
      const next = Math.max(0, Math.min(hunks.length - 1, current + delta));
      state.selectedHunk = next;
      state.diffController?.jump?.(hunks[next], cx);
      this.notifyDiff(cx, state);
      return;
    }
    const changeRows = state.rows.filter(r => r.hunk && (r.kind === "+" || r.kind === "-"));
    if (!changeRows.length) return;
    const currentIdx = changeRows.findIndex(r => r.position === state.cursorLine);
    const nextIdx = currentIdx < 0 ? 0 : Math.max(0, Math.min(changeRows.length - 1, currentIdx + delta));
    const target = changeRows[nextIdx];
    state.cursorLine = target.position;
    state.selectedHunk = target.hunk.hunkIndex;
    if (extend) {
      if (state.lineAnchor === null) state.lineAnchor = (changeRows[Math.max(0, currentIdx)] ?? target).position;
      const lo = Math.min(state.lineAnchor, target.position), hi = Math.max(state.lineAnchor, target.position);
      state.selectedLines.clear();
      for (const line of target.hunk.lines) {
        if ((line.kind === "+" || line.kind === "-") && line.position >= lo && line.position <= hi) state.selectedLines.add(line.position);
      }
    } else {
      state.lineAnchor = target.position;
    }
    state.diffController?.jump?.(target, cx);
    this.notifyDiff(cx, state);
  }

  async close() {
    this.shown = false;
    this.input.release();
    this.bodyInput.release();
    this.filterInput.release();
    this.modalInput.release();
    this.modalSecondInput.release();
    this.modalBody.release();
    this.fileScroll.release();
    this.commitScroll.release();
    for (const state of this.states.values()) {
      state.diffView?.release();
      state.diffScroll?.release();
    }
  }

  render(cx) {
    this.sync(cx);
    const t = theme(), state = this.state;
    if (!state) return panel("git-panel", t)
      .child(header(t).child(uiText("Git", t, "label"))).child(this.message ? message(this.message, t) : skeleton(t));

    const files = state.data.files;
    const selectedFiles = this.selectionFiles();
    const selectionPath = state.selected?.path;
    const hasWork = selectedFiles.some(file => file.untracked || file.worktree !== " ");
    const hasIndex = selectedFiles.some(file => !file.untracked && file.index !== " ");
    const staged = files.filter(file => !file.untracked && file.index !== " ").length;
    const changed = files.filter(file => file.untracked || file.worktree !== " ").length;
    const disabled = Boolean(state.busy);
    const currentBranch = state.branches.find(branch => branch.current);
    const onCurrentBranch = this.isOnCurrentBranch(state);

    const button = (id, label, active, action, enabled = true, extra = {}) =>
      uiButton(id, label, action, t, { variant: active ? "primary" : "secondary", disabled: !enabled, ...extra });
    const tab = (id, label, active, action) => uiTab(id, label, active, action, t).px(6);
    const tabs = () => h_flex().h(30).flex_none().px(metrics.gutter).gap(2).items_center().overflow_x_scrollbar();
    const empty = content => message(content, t).px(8);
    const failure = content => message(content, t, { error: true }).px(8);
    const rowHeight = metrics.tree, commitHeight = 46;

    const fileTabs = [["files", `Files ${files.length}`], ["worktrees", "Worktrees"], ["submodules", "Submodules"]];
    const tree = this.visibleFilesTree(state);
    const auxRows = state.filterQuery && state.focusPanel === "files"
      ? state.aux.filter(item => filterMatch(state.filterQuery, item.name, item.branch, item.path, item.url))
      : state.aux;
    const auxiliary = state.fileTab !== "files";
    const allBranchRows = state.branches.filter(branch => branch.remote === (state.branchTab === "remote"));
    const branchRows = state.filterQuery && state.focusPanel === "branches"
      ? allBranchRows.filter(branch => filterMatch(state.filterQuery, branch.name, branch.upstream))
      : allBranchRows;
    const selectedBranch = branchRows.find(branch => branch.ref === state.selectedRef);
    const visibleCommits = state.filterQuery && state.focusPanel === "commits"
      ? state.commits.filter(c => filterMatch(state.filterQuery, c.subject, c.author, c.short))
      : state.commits;
    const selectedCommitIndex = state.selected?.kind === "commit" ? visibleCommits.findIndex(c => c.id === state.selected.id) : -1;
    const selectedCommit = selectedCommitIndex >= 0 ? visibleCommits[selectedCommitIndex] : null;
    const canReorderCommits = onCurrentBranch && !state.filterQuery && !disabled && visibleCommits.length > 1;

    // LazyGit-style dynamic section sizing: focused section expands, unfocused sections shrink to content.
    const available = Math.max(240, (this.bodyHeight ?? 700) - (state.operation ? 74 : 40) - (state.filterOpen ? 36 : 0));
    const filesFocus = state.focusPanel === "files" || state.focusPanel === "diff";
    const branchFocus = state.focusPanel === "branches";
    const commitFocus = state.focusPanel === "commits";
    const filesCap = available * (filesFocus ? 0.54 : 0.28);
    const branchCap = available * (branchFocus ? 0.44 : 0.22);
    const filesNatural = 38 + Math.max(1, auxiliary ? auxRows.length : tree.length) * rowHeight;
    const branchesNatural = 38 + Math.max(1, branchRows.length) * rowHeight;
    const filesHeight = Math.min(filesCap, filesNatural);
    const branchesHeight = Math.min(branchCap, branchesNatural);

    const sectionTitle = (label, active) => div().text_size(11.5).font_medium()
      .text_color(active ? t.foreground : t.dim).child(label);

    const canCommit = state.amend
      ? Boolean(state.data.head && (staged > 0 || state.commitMessage.trim()) && !disabled)
      : Boolean(staged && state.commitMessage.trim() && !disabled);

    const left = v_flex().id("git-sidebar").size_full().min_h(0).gap(2).border_r(1).border_color(t.border).overflow_hidden()
      // Top repo bar: current branch, ahead/behind, and sync controls
      .child(h_flex().h(36).flex_none().pl(10).pr(6).gap(4).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().text_color(t.dim).child(icon("branch", 13)))
        .child(uiText(state.data.branch || "Git", t, "title").flex_1().min_w(0).truncate())
        .when(Boolean(currentBranch && (currentBranch.ahead || currentBranch.behind)), el => el
          .child(pill(`${currentBranch.behind ? `↓${currentBranch.behind}` : ""}${currentBranch.ahead ? `↑${currentBranch.ahead}` : ""}`, t, t.ansi3)))
        .child(button("git-pull", "↓", false, (_e, cx) => this.syncRemote("pull", cx), !disabled, { variant: "ghost", compact: true }).tooltip("Pull (p)"))
        .child(button("git-push", "↑", false, (_e, cx) => this.syncRemote("push", cx), !disabled, { variant: "ghost", compact: true }).tooltip("Push (P)"))
        .child(button("git-sync-menu", "•••", false, (_e, cx) => {
          this.openContextMenu({ local_position: { x: Math.max(8, (this.leftWidth ?? 280) - 208), y: 36 } }, [
            { label: "Fetch all", shortcut: "f", disabled, action: cx => this.syncRemote("fetch", cx) },
            { label: "Pull", shortcut: "p", disabled, action: cx => this.syncRemote("pull", cx) },
            { label: "Push", shortcut: "P", disabled, action: cx => this.syncRemote("push", cx) },
            { label: "Force push (with lease)…", shortcut: "F", danger: true, disabled, action: cx => this.syncRemote("force-push", cx) },
            { separator: true },
            { label: "Keyboard shortcuts", shortcut: "?", action: cx => this.openModal({ kind: "help" }, cx) },
          ], cx, { fixed: true });
        }, true, { variant: "ghost", compact: true }).tooltip("Sync & shortcuts (?)")))
      // In-progress Git operation banner (rebase / merge / cherry-pick / revert)
      .when(Boolean(state.operation), el => el.child(h_flex().id("git-operation-banner").flex_none().px(10).py(6).gap(6).items_center().bg(t.raised).border_b(1).border_color(t.border)
        .child(pill(state.operation.toUpperCase(), t, t.ansi3))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child("in progress"))
        .child(button("git-op-continue", "Continue", true, (_e, cx) => this.act(() => git.continueOperation(run, state.location, state.operation), cx, { checkOp: true }), !disabled, { compact: true }))
        .when(state.operation !== "merge", b => b.child(button("git-op-skip", "Skip", false, (_e, cx) => this.act(() => git.skipOperation(run, state.location, state.operation), cx, { checkOp: true }), !disabled, { compact: true })))
        .child(button("git-op-abort", "Abort", false, (_e, cx) => this.act(() => git.abortOperation(run, state.location, state.operation), cx, { checkOp: true }), !disabled, { variant: "danger", compact: true }))))
      // Inline filter bar (activated via / or filter icon)
      .when(Boolean(state.filterOpen || state.filterQuery), el => el.child(h_flex().id("git-filter-bar").flex_none().px(8).py(4).gap(6).items_center().border_b(1).border_color(t.border)
        .child(field(t, { height: 26 }).flex_1().min_w(0).px(8)
          .child(div().flex_none().text_color(t.dim).child(icon("search", 12)))
          .child(Input.new(this.filterInput).flex_1().h_full().accessibility_label("Filter")))
        .child(iconButton("git-filter-clear", icon("close", 12), "Close filter", (_e, cx) => {
          state.filterOpen = false; state.filterQuery = ""; this.filterInput.set_value(""); this.typing = false; this.handle.focus(); cx.notify();
        }, t, { compact: true }))))
      // Section 1: Files / Worktrees / Submodules
      .child(surface(t).h(filesHeight).flex_none().border_b(1).border_color(t.border)
        .on_mouse_down("left", (_e, cx) => { if (state.focusPanel !== "files") { state.focusPanel = "files"; this.handle.focus(); cx.notify(); } })
        .child(h_flex().h(32).flex_none().px(metrics.gutter).gap(2).items_center().bg(filesFocus ? t.raised : t.background)
          .child(h_flex().flex_1().min_w(0).gap(2).items_center().overflow_x_scrollbar()
            .children(fileTabs.map(([id, title]) =>
              tab(`git-tab-${id}`, title, state.fileTab === id, (_e, cx) => {
                state.focusPanel = "files"; state.fileTab = id; state.aux = []; state.selectedAux = null; state.auxError = null;
                this.loadAux(cx); cx.notify();
              }))))
          .when(state.fileTab === "files", el => el
            .child(iconButton("git-files-filter", icon("filter", 12), "Filter (/)", (_e, cx) => {
              state.focusPanel = "files"; state.filterOpen = !state.filterOpen;
              if (state.filterOpen) this.filterInput.focus();
              else { state.filterQuery = ""; this.filterInput.set_value(""); this.handle.focus(); }
              cx.notify();
            }, t, { compact: true, selected: Boolean(state.filterOpen && state.focusPanel === "files") })))
          .when(state.fileTab === "worktrees", el => el
            .child(iconButton("git-worktree-add", icon("plus", 12), "New worktree (n)", (_e, cx) => this.promptCreateWorktree(cx), t, { compact: true, disabled }))
            .child(button("git-worktree-prune", "Prune", false, (_e, cx) => this.act(() => git.pruneWorktrees(run, state.location), cx), !disabled, { variant: "ghost", compact: true }))))
        .when(Boolean(state.data.statsError), el => el.child(failure(state.data.statsError).px(metrics.inset)))
        .child(div().relative().flex_1().min_h(0).px(metrics.gutter).pb(4)
          .when(state.fileTab === "files" && tree.length > 0, el => el
            .child(fileTreeList({ id: "git-files-list", tree, collapsed: state.collapsed, selected: state.selected, scroll: this.fileScroll,
              onSelect: (key, cx) => {
                if (key.startsWith("d:")) this.selectDirectory(key.slice(2), cx);
                else if (key.startsWith("f:")) this.selectFile(key.slice(2), cx);
              },
              onSecondaryClick: (key, event, cx) => {
                if (key.startsWith("d:")) this.selectDirectory(key.slice(2), cx, false);
                else if (key.startsWith("f:")) this.selectFile(key.slice(2), cx);
                const targets = this.selectionFiles();
                const targetPath = state.selected?.path;
                const canStage = targets.some(f => f.untracked || f.worktree !== " ");
                const canUnstage = targets.some(f => !f.untracked && f.index !== " ");
                this.openContextMenu(event, [
                  canStage ? { label: "Stage", shortcut: "Space", action: cx => this.act(() => git.stage(run, state.location, targetPath), cx) } : null,
                  canUnstage ? { label: "Unstage", shortcut: "Space", action: cx => this.act(() => git.unstage(run, state.location, targetPath, Boolean(state.data.head)), cx) } : null,
                  canStage ? { label: "Discard unstaged", shortcut: "d", danger: true, action: cx => this.confirmDiscardSelection(cx, targets, targetPath, false) } : null,
                  canUnstage ? { label: "Discard all changes", danger: true, action: cx => this.confirmDiscardSelection(cx, targets, targetPath, true) } : null,
                  { separator: true },
                  { label: files.some(f => f.untracked || f.worktree !== " ") ? "Stage all" : "Unstage all", shortcut: "a",
                    action: cx => this.act(() => files.some(f => f.untracked || f.worktree !== " ") ? git.stage(run, state.location, ".") : git.unstage(run, state.location, ".", Boolean(state.data.head)), cx) },
                ], cx);
              },
            }, t)))
          .when(state.fileTab === "files" && !tree.length, el => el.child(state.loading ? skeleton(t, 1).px(8) : empty(state.filterQuery ? "No matching files" : "No uncommitted changes")))
          .when(state.fileTab !== "files", el => el.child(v_flex().size_full().overflow_y_scrollbar()
            .children(auxRows.map(item => uiRow(t, { selected: state.selectedAux?.path === item.path, height: rowHeight })
              .id(`git-aux-${item.path}`)
              .on_click((_e, cx) => { state.focusPanel = "files"; state.selectedAux = item; this.handle.focus(); cx.notify(); })
              .when(state.fileTab === "worktrees", el2 => el2.on_mouse_down("right", (event, cx) => {
                state.selectedAux = item;
                this.openContextMenu(event, [
                  { label: "Open in space", shortcut: "Enter", action: () => this.openWorktreeSpace(item) },
                  { label: "New worktree…", shortcut: "n", action: cx => this.promptCreateWorktree(cx) },
                  { label: "Remove worktree…", shortcut: "d", danger: true, disabled: Boolean(item.main || item.current), action: cx => this.confirmRemoveWorktree(item, cx) },
                  { separator: true },
                  { label: "Prune stale worktrees", shortcut: "x", action: cx => this.act(() => git.pruneWorktrees(run, state.location), cx) },
                ], cx);
              }))
              .child(div().min_w(0).truncate().child(state.fileTab === "worktrees"
                ? `${item.current ? "* " : ""}${item.name} ${item.branch}${item.main ? " (main worktree)" : ""}` : item.path))))
            .when(Boolean(state.auxError), el => el.child(failure(state.auxError)))
            .when(!auxRows.length && !state.auxError, el => el.child(state.auxLoading ? skeleton(t, 1).px(8) : empty(`No ${state.fileTab}`)))))))
      // Section 2: Branches (Local / Remote)
      .child(surface(t).h(branchesHeight).flex_none().border_b(1).border_color(t.border)
        .on_mouse_down("left", (_e, cx) => { if (state.focusPanel !== "branches") { state.focusPanel = "branches"; this.handle.focus(); cx.notify(); } })
        .child(h_flex().h(32).flex_none().px(metrics.gutter).gap(2).items_center().bg(branchFocus ? t.raised : t.background)
          .child(h_flex().flex_1().min_w(0).gap(2).items_center()
            .child(tab("git-local-branches", "Local branches", state.branchTab === "local", (_e, cx) => { state.focusPanel = "branches"; state.branchTab = "local"; cx.notify(); }))
            .child(tab("git-remote-branches", "Remote", state.branchTab === "remote", (_e, cx) => { state.focusPanel = "branches"; state.branchTab = "remote"; cx.notify(); })))
          .child(iconButton("git-branch-new", icon("plus", 12), "Create branch (n)", (_e, cx) => this.promptCreateBranch(cx), t, { compact: true, disabled })))
        .child(v_flex().id("git-branches-list").flex_1().min_h(0).overflow_y_scrollbar().px(metrics.gutter).children(branchRows.map(branch =>
          uiRow(t, { selected: branch.ref === state.selectedRef, height: rowHeight }).id(`branch-${branch.ref}`).gap(6)
            .on_click((_e, cx) => this.selectBranch(branch, cx))
            .on_mouse_down("right", (event, cx) => {
              this.selectBranch(branch, cx);
              this.openContextMenu(event, [
                !branch.current ? { label: "Checkout", shortcut: "Enter", action: cx => this.act(() => git.checkout(run, state.location, branch), cx) } : null,
                { label: "New branch from here…", shortcut: "n", action: cx => this.promptCreateBranch(cx, branch.name) },
                !branch.current ? { label: "Merge into current…", shortcut: "M", action: cx => this.confirmMergeBranch(branch, cx) } : null,
                !branch.current ? { label: "Rebase current onto…", shortcut: "r", action: cx => this.confirmRebaseBranch(branch, cx) } : null,
                !branch.remote ? { label: "Rename…", shortcut: "R", action: cx => this.promptRenameBranch(branch, cx) } : null,
                !branch.remote ? { label: "Set upstream…", shortcut: "u", action: cx => this.promptUpstream(branch, cx) } : null,
                !branch.current ? { separator: true } : null,
                !branch.current ? { label: branch.remote ? "Delete remote branch…" : "Delete branch…", shortcut: "d", danger: true, action: cx => this.confirmDeleteBranch(branch, cx) } : null,
              ], cx);
            })
            .tooltip(`${branch.name}\n${branch.hash}${branch.upstream ? `\nUpstream: ${branch.upstream}` : ""}${branch.worktree ? `\nWorktree: ${branch.worktree}` : ""}`)
            .child(h_flex().w(26).flex_none().items_center().text_size(11).text_color(branch.current ? t.ansi2 : t.dim)
              .child(branch.current ? icon("check", 12) : branch.remote ? "" : branchAge(branch.timestamp)))
            .child(div().flex_1().min_w(0).truncate().child(branch.name))
            .when(Boolean(!branch.remote && !branch.current && branch.worktree), el => el.child(div().flex_none().text_color(t.dim).child(icon("branch", 12)).tooltip(`Linked worktree: ${branch.worktree}`)))
            .when(Boolean(!branch.remote && branch.upstream), el => el.child(div().flex_none().text_size(11.5).text_color(branch.gone ? t.ansi1 : branch.ahead || branch.behind ? t.ansi3 : t.ansi2)
              .child(branch.gone ? "gone" : `${branch.behind ? `↓${branch.behind}` : ""}${branch.ahead ? `↑${branch.ahead}` : ""}` || "✓")))
            .when(Boolean(!branch.remote && branch.behindBase), el => el.child(div().flex_none().text_size(11.5).text_color(t.ansi6).child(`↓${branch.behindBase}`).tooltip("Commits behind main/master")))
            .when(branch.remote, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(branch.hash)))))
          .when(Boolean(state.branchError), el => el.child(failure(state.branchError)))
          .when(!branchRows.length && !state.branchError, el => el.child(empty(state.filterQuery ? "No matching branches" : "No branches")))))
      // Section 3: Commits (draggable) + Commit Composer
      .child(surface(t).flex_1().min_h(160)
        .on_mouse_down("left", (_e, cx) => { if (state.focusPanel !== "commits") { state.focusPanel = "commits"; this.handle.focus(); cx.notify(); } })
        .child(h_flex().h(30).flex_none().px(12).gap(6).items_center().bg(commitFocus ? t.raised : t.background)
          .child(sectionTitle("Commits", commitFocus))
          .when(Boolean(state.selectedRef && !onCurrentBranch), el => el
            .child(pill(state.branches.find(b => b.ref === state.selectedRef)?.name ?? state.selectedRef, t, t.accent))
            .child(iconButton("git-commits-reset-ref", icon("close", 11), "Back to current branch", (_e, cx) => {
              state.selectedRef = null; state.commits = []; state.moreCommits = false; state.commitLimit = 100; this.loadCommits(cx); cx.notify();
            }, t, { compact: true })))
          .child(div().flex_1())
          .when(canReorderCommits, el => el.child(div().text_size(10.5).text_color(t.dim).child("Drag to reorder"))))
        .child(div().id("git-commits-wrap").relative().flex_1().min_h(0).px(metrics.gutter)
          .on_mouse_down("left", (e, cx) => {
            if (!canReorderCommits || e?.local_position == null) return;
            const idx = Math.max(0, Math.min(visibleCommits.length - 1, (state.commitVisibleStart ?? 0) + Math.floor(e.local_position.y / commitHeight)));
            this.commitDrag = { fromIndex: idx, overIndex: idx, startY: e.local_position.y, active: false };
          })
          .on_mouse_move((e, cx) => {
            if (!this.commitDrag || e?.local_position == null) return;
            if (!this.commitDrag.active && Math.abs(e.local_position.y - this.commitDrag.startY) >= 8) this.commitDrag.active = true;
            if (!this.commitDrag.active) return;
            const over = Math.max(0, Math.min(visibleCommits.length - 1, (state.commitVisibleStart ?? 0) + Math.floor(e.local_position.y / commitHeight)));
            if (over !== this.commitDrag.overIndex) { this.commitDrag.overIndex = over; cx.notify(); }
          })
          .on_mouse_up("left", (e, cx) => {
            const drag = this.commitDrag;
            this.commitDrag = null;
            if (!drag) return;
            const y = e?.local_position?.y ?? drag.startY;
            const moved = drag.active || Math.abs(y - drag.startY) >= 8;
            const toIndex = Math.max(0, Math.min(visibleCommits.length - 1, (state.commitVisibleStart ?? 0) + Math.floor(y / commitHeight)));
            if (moved && toIndex !== drag.fromIndex) {
              this.suppressCommitClick = true;
              this.reorderCommit(drag.fromIndex, toIndex, cx);
            }
            cx.notify();
          })
          .when(visibleCommits.length > 0, el => el.child(v_virtual_list("git-commits-list", visibleCommits.length, commitHeight,
            i => visibleCommits[i].id, range => {
              state.commitVisibleStart = range.start;
              state.commitVisibleEnd = range.end;
              const drag = this.commitDrag?.active ? this.commitDrag : null;
              return visibleCommits.slice(range.start, range.end).map((item, offset) => {
                const index = range.start + offset;
                const isSource = Boolean(drag && drag.fromIndex === index);
                const isTargetAbove = Boolean(drag && drag.overIndex === index && drag.overIndex < drag.fromIndex);
                const isTargetBelow = Boolean(drag && drag.overIndex === index && drag.overIndex > drag.fromIndex);
                return uiRow(t, { selected: state.selected?.id === item.id, height: commitHeight }).flex_col().items_stretch().justify_center().gap(2)
                  .when(canReorderCommits, r => r.cursor_grab())
                  .when(isSource, r => r.opacity(0.45))
                  .when(isTargetAbove, r => r.border_t(2).border_color(t.accent))
                  .when(isTargetBelow, r => r.border_b(2).border_color(t.accent))
                  .child(uiText(item.subject, t).truncate().tooltip(item.subject))
                  .child(h_flex().gap(6).items_center()
                    .child(div().size(6).rounded(3).flex_none().bg(item.remote ? t.dim : t.ansi3).tooltip(item.remote ? "Reachable from a remote branch" : "Local only"))
                    .child(uiText(item.short, t, "meta").font_family(settings().font_family).text_size(11).flex_none())
                    .child(uiText(item.author, t, "meta").min_w(0).truncate())
                    .child(uiText(item.age, t, "meta").flex_none()));
              });
            })
            .size_full().track_scroll(this.commitScroll)
            .on_item_click((key, cx) => {
              if (this.suppressCommitClick) { this.suppressCommitClick = false; return; }
              const item = state.commits.find(commit => commit.id === key);
              if (item) this.selectCommit(item, cx);
            })
            .on_item_secondary_click((key, event, cx) => {
              const item = state.commits.find(commit => commit.id === key);
              if (!item) return;
              this.selectCommit(item, cx);
              const idx = state.commits.findIndex(c => c.id === key);
              this.openContextMenu(event, onCurrentBranch ? [
                { label: "Reword…", shortcut: "r", action: cx => this.promptRewordCommit(item, cx) },
                { label: "Fixup into parent", shortcut: "f", disabled: idx >= state.commits.length - 1, action: cx => this.confirmSquashCommit(item, "fixup", cx) },
                { label: "Squash into parent", shortcut: "s", disabled: idx >= state.commits.length - 1, action: cx => this.confirmSquashCommit(item, "squash", cx) },
                { separator: true },
                { label: "Move up", shortcut: "Ctrl+k", disabled: idx <= 0 || Boolean(state.filterQuery), action: cx => this.reorderCommit(idx, idx - 1, cx) },
                { label: "Move down", shortcut: "Ctrl+j", disabled: idx >= state.commits.length - 1 || Boolean(state.filterQuery), action: cx => this.reorderCommit(idx, idx + 1, cx) },
                { separator: true },
                { label: "Reset branch here…", shortcut: "g", action: cx => this.promptResetCommit(item, cx) },
                { label: "Revert commit…", shortcut: "t", action: cx => this.confirmRevertCommit(item, cx) },
                { label: "Drop commit…", shortcut: "d", danger: true, action: cx => this.confirmDropCommit(item, cx) },
              ] : [
                { label: "Cherry-pick onto current", shortcut: "v", action: cx => this.act(() => git.cherryPick(run, state.location, item.id), cx, { checkOp: true }) },
                { label: "Reset current branch here…", shortcut: "g", action: cx => this.promptResetCommit(item, cx) },
              ], cx);
            }))
            .child(Scrollbar.vertical("git-commits-list").viewport_from_layout().absolute().inset_0()))
          .when(Boolean(state.commitError), el => el.child(failure(state.commitError)))
          .when(!visibleCommits.length && !state.commitError, el => el.child(state.commitsLoading ? skeleton(t, 1).px(8) : empty(state.filterQuery ? "No matching commits" : "No commits"))))
        // Commit composer (summary + optional multiline body + amend toggle)
        .child(v_flex().flex_none().p(metrics.gutter).gap(6).border_t(1).border_color(t.border)
          .child(field(t).id("git-commit-message").w_full().min_w(0).when(this.typing, el => el.border_color(t.accent))
            .child(Input.new(this.input).h_full().accessibility_label("Commit message")))
          .when(Boolean(state.showCommitBody || state.commitBody), el => el
            .child(field(t, { height: 68 }).id("git-commit-body").w_full().min_w(0).py(4).items_start()
              .child(Textarea.new(this.bodyInput).size_full().accessibility_label("Commit body"))))
          .child(h_flex().items_center().gap(4).pl(2)
            .child(uiText(`${staged} staged`, t, "meta").text_size(11).flex_1().min_w(0).truncate())
            .child(button("git-commit-body-toggle", "Body", false, (_e, cx) => {
              state.showCommitBody = !state.showCommitBody;
              if (state.showCommitBody) this.bodyInput.focus();
              cx.notify();
            }, true, { variant: "ghost", compact: true, selected: Boolean(state.showCommitBody || state.commitBody) }).px(6).tooltip("Toggle multiline commit body (C)"))
            .child(button("git-commit-amend-toggle", "Amend", false, (_e, cx) => this.toggleAmend(cx), Boolean(state.data.head && !disabled),
              { variant: "ghost", compact: true, selected: state.amend }).px(6).tooltip("Amend HEAD commit (A)"))
            .child(button("git-commit", state.amend ? "Amend" : "Commit", true, (_e, cx) => this.commit(cx), canCommit, { compact: true })))));

    const canDiffAct = this.diffInteractive(state) && this.hunks(state).length > 0;
    const selectedLineCount = state.selectedLines?.size ?? 0;

    const diff = surface(t).size_full().min_w(0).min_h(0)
      .on_mouse_down("left", (_e, cx) => { if (canDiffAct && state.focusPanel !== "diff") { state.focusPanel = "diff"; this.handle.focus(); this.notifyDiff(cx, state); } })
      .child(h_flex().h(36).flex_none().pl(metrics.inset).pr(metrics.gutter).gap(6).items_center().border_b(1).border_color(t.border)
        .bg(state.focusPanel === "diff" ? t.raised : t.background)
        .child(uiText(auxiliary ? (state.fileTab === "worktrees" ? "Worktree" : "Submodule") : state.selected?.kind === "commit" ? "Patch"
          : state.diffMode === "staged" ? "Staged changes" : "Unstaged changes", t, "label").flex_1().min_w(0).truncate())
        .when(canDiffAct, el => el
          .child(tab("git-mode-hunk", "Hunk", state.diffInteractionMode === "hunk", (_e, cx) => {
            state.diffInteractionMode = "hunk"; state.selectedLines.clear(); this.notifyDiff(cx, state);
          }))
          .child(tab("git-mode-line", "Line", state.diffInteractionMode === "line", (_e, cx) => {
            state.diffInteractionMode = "line"; this.notifyDiff(cx, state);
          })))
        .when(Boolean(canDiffAct && state.diffInteractionMode === "line" && selectedLineCount > 0), el => el
          .child(button("git-lines-toggle", `${state.diffMode === "staged" ? "Unstage" : "Stage"} ${selectedLineCount}`, true,
            (_e, cx) => this.applySelectedLines("toggle", cx), !disabled, { compact: true }))
          .when(state.diffMode !== "staged", b => b
            .child(button("git-lines-discard", "Discard", false, (_e, cx) => this.applySelectedLines("discard", cx), !disabled, { variant: "danger", compact: true }))))
        .when(Boolean(!auxiliary && hasWork && hasIndex), el => el
          .child(tab("git-view-worktree", "Unstaged", state.diffMode === "worktree", (_e, cx) => { state.diffMode = "worktree"; this.loadPreview(cx); cx.notify(); }))
          .child(tab("git-view-staged", "Staged", state.diffMode === "staged", (_e, cx) => { state.diffMode = "staged"; this.loadPreview(cx); cx.notify(); }))))
      .when(!auxiliary && !state.selected, el => el.child(message("Select a changed file, folder or commit", t).flex_none()))
      .when(Boolean(!auxiliary && state.previewError), el => el.child(message(state.previewError, t, { error: true })))
      .when(Boolean(!auxiliary && state.previewLoading && !state.rows.length), el => el.child(skeleton(t)))
      .when(auxiliary, el => el.child(v_flex().flex_1().min_h(0).px(metrics.inset).py(12).gap(10).overflow_y_scrollbar()
        .children(state.selectedAux ? [
          ["Name", state.selectedAux.name + (state.selectedAux.main ? " (main worktree)" : "")],
          ...(state.fileTab === "worktrees" ? [["Branch", state.selectedAux.branch]] : []),
          ["Path", state.selectedAux.path],
          ...(state.fileTab === "submodules" ? [["Url", state.selectedAux.url]] : []),
        ].map(([label, value]) => h_flex().gap(12).items_start().child(div().w(60).flex_none().text_color(t.dim).child(label))
          .child(div().flex_1().min_w(0).child(value))) : [])
        .when(Boolean(state.fileTab === "worktrees" && state.selectedAux), el2 => el2
          .child(h_flex().gap(8).pt(6).flex_wrap()
            .child(button("git-worktree-open", "Open in space", true, () => this.openWorktreeSpace(state.selectedAux), true))
            .child(button("git-worktree-new", "New worktree…", false, (_e, cx) => this.promptCreateWorktree(cx), !disabled))
            .child(button("git-worktree-remove", "Remove", false, (_e, cx) => this.confirmRemoveWorktree(state.selectedAux, cx),
              !disabled && !state.selectedAux.main && !state.selectedAux.current, { variant: "danger" }))
            .child(button("git-worktree-prune-detail", "Prune stale", false, (_e, cx) => this.act(() => git.pruneWorktrees(run, state.location), cx), !disabled, { variant: "ghost" }))))))
      .when(!auxiliary && Boolean(state.diffView), el => el.child(div().flex_1().min_h(0).font_normal().text_size(12)
        .child(state.diffView)));

    return panel("git-panel", t).relative().track_focus(this.handle)
      .on_size_change((size) => {
        if (size.width > 0) this.panelWidth = size.width;
        if (size.height > 0) this.panelHeight = size.height;
      })
      .on_mouse_down("right", (event, cx) => {
        if (this.contextMenu?.pendingPosition && event?.local_position) {
          this.contextMenu.x = event.local_position.x;
          this.contextMenu.y = event.local_position.y;
          this.contextMenu.maxX = this.panelWidth ?? 720;
          this.contextMenu.maxY = this.panelHeight ?? this.bodyHeight ?? 680;
          this.contextMenu.pendingPosition = false;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.commitDrag) { this.commitDrag = null; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (this.modal) {
          if (e.key === "escape") { cx.stop_propagation(); this.closeModal(cx); return; }
          if (e.key === "enter" && !this.typing && this.modal.kind === "confirm") { cx.stop_propagation(); this.confirmModal(cx); return; }
          return;
        }
        if (this.contextMenu && e.key === "escape") {
          cx.stop_propagation(); this.contextMenu = null; cx.notify(); return;
        }
        if (e.key === "escape" && this.typing) {
          this.typing = false;
          if (state.filterOpen && !state.filterQuery) state.filterOpen = false;
          this.handle.focus(); cx.stop_propagation(); cx.notify(); return;
        }
        if (this.typing || e.is_held) return;
        const mods = e.modifiers ?? {};
        const ctrl = Boolean(mods.control);
        const shift = Boolean(mods.shift);
        const otherMod = Boolean(mods.alt || mods.platform || mods.function);
        if (otherMod) return;

        // Ctrl+j / Ctrl+k (or Ctrl+Up/Down): reorder selected commit on current branch
        if (ctrl) {
          if (state.focusPanel === "commits" && selectedCommitIndex >= 0 && canReorderCommits) {
            if (e.key === "k" || e.key === "up") { cx.stop_propagation(); this.reorderCommit(selectedCommitIndex, selectedCommitIndex - 1, cx); return; }
            if (e.key === "j" || e.key === "down") { cx.stop_propagation(); this.reorderCommit(selectedCommitIndex, selectedCommitIndex + 1, cx); return; }
          }
          return;
        }

        // Escape outside typing: leave diff panel or clear active filter
        if (e.key === "escape") {
          if (state.focusPanel === "diff") { cx.stop_propagation(); state.focusPanel = "files"; this.notifyDiff(cx, state); return; }
          if (state.filterOpen || state.filterQuery) {
            cx.stop_propagation(); state.filterOpen = false; state.filterQuery = ""; this.filterInput.set_value(""); cx.notify(); return;
          }
          return;
        }

        // Global shortcuts
        if (e.key === "?" || (e.key === "/" && shift)) {
          cx.stop_propagation(); this.openModal({ kind: "help" }, cx); return;
        }
        if (e.key === "/" && !shift) {
          cx.stop_propagation(); state.filterOpen = true; this.filterInput.focus(); cx.notify(); return;
        }
        if (e.key === "1" && !shift) {
          cx.stop_propagation();
          if (state.focusPanel === "files") {
            const order = ["files", "worktrees", "submodules"];
            state.fileTab = order[(order.indexOf(state.fileTab) + 1) % order.length];
            state.aux = []; state.selectedAux = null; state.auxError = null; this.loadAux(cx);
          } else state.focusPanel = "files";
          cx.notify(); return;
        }
        if (e.key === "2" && !shift) {
          cx.stop_propagation();
          if (state.focusPanel === "branches") state.branchTab = state.branchTab === "local" ? "remote" : "local";
          else state.focusPanel = "branches";
          cx.notify(); return;
        }
        if (e.key === "3" && !shift) {
          cx.stop_propagation(); state.focusPanel = "commits"; cx.notify(); return;
        }
        if (e.key === "4" && !shift) {
          cx.stop_propagation();
          if (canDiffAct) { state.focusPanel = "diff"; this.notifyDiff(cx, state); }
          return;
        }
        if ((e.key === "[" || e.key === "]") && !shift) {
          cx.stop_propagation();
          const dir = e.key === "]" ? 1 : -1;
          if (state.focusPanel === "files") {
            const order = ["files", "worktrees", "submodules"];
            state.fileTab = order[(order.indexOf(state.fileTab) + dir + order.length) % order.length];
            state.aux = []; state.selectedAux = null; state.auxError = null; this.loadAux(cx);
          } else if (state.focusPanel === "branches") {
            state.branchTab = state.branchTab === "local" ? "remote" : "local";
          } else if (state.focusPanel === "diff" && hasWork && hasIndex) {
            state.diffMode = state.diffMode === "worktree" ? "staged" : "worktree";
            this.loadPreview(cx);
          }
          cx.notify(); return;
        }
        if (e.key === "p" || e.key === "P") {
          cx.stop_propagation();
          this.syncRemote(e.key === "P" || shift ? "push" : "pull", cx);
          return;
        }
        if (e.key === "F" || (e.key === "f" && shift)) {
          cx.stop_propagation(); this.syncRemote("force-push", cx); return;
        }
        if (e.key === "c" || e.key === "C") {
          cx.stop_propagation();
          if (e.key === "C" || shift) state.showCommitBody = true;
          this.input.focus();
          cx.notify(); return;
        }
        if (e.key === "A" || (e.key === "a" && shift)) {
          cx.stop_propagation(); this.toggleAmend(cx); return;
        }

        // Diff panel keys (hunk & line staging/discarding)
        if (state.focusPanel === "diff" && canDiffAct) {
          if (e.key === "h" || e.key === "left") { cx.stop_propagation(); state.focusPanel = "files"; this.notifyDiff(cx, state); return; }
          if (e.key === "v" && !shift) {
            cx.stop_propagation();
            state.diffInteractionMode = state.diffInteractionMode === "hunk" ? "line" : "hunk";
            state.selectedLines.clear();
            this.notifyDiff(cx, state); return;
          }
          if (e.key === "j" || e.key === "down" || e.key === "J") { cx.stop_propagation(); this.moveDiffSelection(1, shift || e.key === "J", cx); return; }
          if (e.key === "k" || e.key === "up" || e.key === "K") { cx.stop_propagation(); this.moveDiffSelection(-1, shift || e.key === "K", cx); return; }
          if (e.key === "n" || e.key === "N") {
            cx.stop_propagation();
            const hunks = this.hunks(state);
            if (hunks.length) {
              const delta = (e.key === "N" || shift) ? -1 : 1;
              state.selectedHunk = Math.max(0, Math.min(hunks.length - 1, (state.selectedHunk ?? 0) + delta));
              state.diffController?.jump?.(hunks[state.selectedHunk], cx);
              this.notifyDiff(cx, state);
            }
            return;
          }
          if (e.key === "space" && !shift) {
            cx.stop_propagation();
            if (state.diffInteractionMode === "line") this.applySelectedLines("toggle", cx);
            else { const h = this.hunks(state)[state.selectedHunk ?? 0]; if (h) this.applyHunk(h, "toggle", cx); }
            return;
          }
          if (e.key === "d" && !shift && state.diffMode !== "staged") {
            cx.stop_propagation();
            if (state.diffInteractionMode === "line") this.applySelectedLines("discard", cx);
            else { const h = this.hunks(state)[state.selectedHunk ?? 0]; if (h) this.confirmDiscardHunk(h, cx); }
            return;
          }
          if (e.key === "f" && !shift) { cx.stop_propagation(); this.syncRemote("fetch", cx); return; }
          return;
        }

        // Branches panel keys
        if (state.focusPanel === "branches") {
          if (e.key === "f" && !shift) { cx.stop_propagation(); this.syncRemote("fetch", cx); return; }
          if ((e.key === "j" || e.key === "down" || e.key === "k" || e.key === "up") && !shift && branchRows.length) {
            cx.stop_propagation();
            const idx = branchRows.findIndex(b => b.ref === state.selectedRef);
            const delta = (e.key === "j" || e.key === "down") ? 1 : -1;
            const next = idx < 0 ? 0 : Math.max(0, Math.min(branchRows.length - 1, idx + delta));
            this.selectBranch(branchRows[next], cx);
            return;
          }
          if (e.key === "n" && !shift) { cx.stop_propagation(); this.promptCreateBranch(cx); return; }
          if (!selectedBranch) return;
          if ((e.key === "space" || e.key === "enter") && !shift && !selectedBranch.current) {
            cx.stop_propagation(); this.act(() => git.checkout(run, state.location, selectedBranch), cx); return;
          }
          if (e.key === "d" && !shift && !selectedBranch.current) { cx.stop_propagation(); this.confirmDeleteBranch(selectedBranch, cx); return; }
          if ((e.key === "R" || (e.key === "r" && shift)) && !selectedBranch.remote) { cx.stop_propagation(); this.promptRenameBranch(selectedBranch, cx); return; }
          if ((e.key === "M" || (e.key === "m" && shift)) && !selectedBranch.current) { cx.stop_propagation(); this.confirmMergeBranch(selectedBranch, cx); return; }
          if (e.key === "r" && !shift && !selectedBranch.current) { cx.stop_propagation(); this.confirmRebaseBranch(selectedBranch, cx); return; }
          if (e.key === "u" && !shift && !selectedBranch.remote) { cx.stop_propagation(); this.promptUpstream(selectedBranch, cx); return; }
          return;
        }

        // Commits panel keys
        if (state.focusPanel === "commits") {
          if ((e.key === "j" || e.key === "down" || e.key === "k" || e.key === "up") && !shift && visibleCommits.length) {
            cx.stop_propagation();
            const delta = (e.key === "j" || e.key === "down") ? 1 : -1;
            const next = selectedCommitIndex < 0 ? 0 : Math.max(0, Math.min(visibleCommits.length - 1, selectedCommitIndex + delta));
            this.selectCommit(visibleCommits[next], cx);
            this.commitScroll.scroll_to_item(next, "center");
            return;
          }
          if (!selectedCommit) return;
          if (e.key === "g" && !shift) { cx.stop_propagation(); this.promptResetCommit(selectedCommit, cx); return; }
          if (onCurrentBranch) {
            if (e.key === "r" && !shift) { cx.stop_propagation(); this.promptRewordCommit(selectedCommit, cx); return; }
            if (e.key === "f" && !shift) { cx.stop_propagation(); this.confirmSquashCommit(selectedCommit, "fixup", cx); return; }
            if (e.key === "s" && !shift) { cx.stop_propagation(); this.confirmSquashCommit(selectedCommit, "squash", cx); return; }
            if (e.key === "d" && !shift) { cx.stop_propagation(); this.confirmDropCommit(selectedCommit, cx); return; }
            if (e.key === "t" && !shift) { cx.stop_propagation(); this.confirmRevertCommit(selectedCommit, cx); return; }
          } else if (e.key === "v" && !shift) {
            cx.stop_propagation();
            this.act(() => git.cherryPick(run, state.location, selectedCommit.id), cx, { checkOp: true });
            return;
          }
          return;
        }

        // Files / Worktrees / Submodules panel keys
        if (e.key === "f" && !shift) { cx.stop_propagation(); this.syncRemote("fetch", cx); return; }
        if (state.fileTab !== "files") {
          if ((e.key === "j" || e.key === "down" || e.key === "k" || e.key === "up") && !shift && auxRows.length) {
            cx.stop_propagation();
            const idx = auxRows.findIndex(item => item.path === state.selectedAux?.path);
            const delta = (e.key === "j" || e.key === "down") ? 1 : -1;
            const next = idx < 0 ? 0 : Math.max(0, Math.min(auxRows.length - 1, idx + delta));
            state.selectedAux = auxRows[next]; cx.notify(); return;
          }
          if (state.fileTab === "worktrees") {
            if (e.key === "n" && !shift) { cx.stop_propagation(); this.promptCreateWorktree(cx); return; }
            if (e.key === "x" && !shift) { cx.stop_propagation(); this.act(() => git.pruneWorktrees(run, state.location), cx); return; }
            if ((e.key === "enter" || e.key === "o") && !shift && state.selectedAux) { cx.stop_propagation(); this.openWorktreeSpace(state.selectedAux); return; }
            if (e.key === "d" && !shift && state.selectedAux) { cx.stop_propagation(); this.confirmRemoveWorktree(state.selectedAux, cx); return; }
          }
          return;
        }

        if (shift) return;
        if ((e.key === "j" || e.key === "down" || e.key === "k" || e.key === "up") && tree.length) {
          cx.stop_propagation();
          const idx = tree.findIndex(row => row.children ? state.selected?.kind === "directory" && state.selected.path === row.path
            : state.selected?.kind === "file" && state.selected.path === row.file?.path);
          const delta = (e.key === "j" || e.key === "down") ? 1 : -1;
          const next = idx < 0 ? 0 : Math.max(0, Math.min(tree.length - 1, idx + delta));
          const row = tree[next];
          if (row.children) this.selectDirectory(row.path, cx, false);
          else this.selectFile(row.file.path, cx);
          this.fileScroll.scroll_to_item(next, "center");
          return;
        }
        if (e.key === "h" || e.key === "left") {
          if (state.selected?.kind === "directory" && !state.collapsed.has(state.selected.path)) {
            cx.stop_propagation();
            state.collapsed.add(state.selected.path);
            state.tree = fileTree(state.data.files, state.collapsed);
            cx.notify();
          }
          return;
        }
        if (e.key === "l" || e.key === "right" || e.key === "enter") {
          cx.stop_propagation();
          if (state.selected?.kind === "directory" && state.collapsed.has(state.selected.path)) {
            state.collapsed.delete(state.selected.path);
            state.tree = fileTree(state.data.files, state.collapsed);
            cx.notify();
          } else if (canDiffAct) {
            state.focusPanel = "diff";
            this.notifyDiff(cx, state);
          }
          return;
        }
        if (e.key === "d") {
          if (state.selected?.kind === "commit") return;
          cx.stop_propagation();
          this.confirmDiscardSelection(cx, selectedFiles, selectionPath, false);
          return;
        }
        if (e.key !== "space" && e.key !== "a") return;
        if (state.selected?.kind === "commit") return;
        const all = e.key === "a", targets = all ? files : selectedFiles, path = all ? "." : selectionPath;
        if (!targets.length || !path) return;
        cx.stop_propagation();
        this.act(() => targets.some(file => file.untracked || file.worktree !== " ")
          ? git.stage(run, state.location, path) : git.unstage(run, state.location, path, Boolean(state.data.head)), cx);
      })
      .when(Boolean(state.actionError || state.error), el => el.child(h_flex().flex_none().items_center().pr(8)
        .child(message(state.actionError || state.error, t, { error: true }).flex_1().min_w(0))
        .when(Boolean(state.actionError), b => b.child(iconButton("git-error-dismiss", icon("close", 12), "Dismiss error",
          (_e, cx) => { state.actionError = null; cx.notify(); }, t, { compact: true })))))
      .when(Boolean(state.syncing), el => el.child(uiText(state.syncing, t, "meta").px(metrics.inset).py(4)))
      .child(h_flex().id("git-native-root").flex_1().min_h(0).items_stretch().gap(0)
        .on_size_change((size, cx) => {
          const width = Math.min(360, Math.max(220, Math.round(size.width * 0.36)));
          if (size.width !== this.panelWidth || size.height !== this.bodyHeight) {
            if (!this.leftWidth) this.leftWidth = width;
            this.panelWidth = size.width;
            this.bodyHeight = size.height;
            cx.notify();
          }
        })
        .child(h_resizable("git-split").size_full()
          .on_resize((sizes) => { if (sizes?.[0] > 0) this.leftWidth = sizes[0]; })
          .child(resizable_panel().size(this.leftWidth ?? 280).size_range(230, 480).child(left))
          .child(resizable_panel().child(diff))))
      .when(Boolean(this.contextMenu), el => el.child(renderContextMenu(this.contextMenu, t, cx => { this.contextMenu = null; cx.notify(); })))
      .when(Boolean(this.modal), el => el.child(renderModal(this.modal,
        { primary: this.modalInput, secondary: this.modalSecondInput, body: this.modalBody }, t,
        {
          onClose: cx => this.closeModal(cx),
          onConfirm: cx => this.confirmModal(cx),
          onToggleOption: cx => { if (this.modal) { this.modal.checked = !this.modal.checked; cx.notify(); } },
          onSelectChoice: (value, cx) => { if (this.modal) { this.modal.choice = value; cx.notify(); } },
        })));
  }
}
