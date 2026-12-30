# Changelog

## 2.2.1

Check the Git blob for a pending worktree edit against the file that
landed. A later commit to the same path no longer inherits an abandoned
worktree's edit.

## 2.2.0

Capture a baseline on first entry per checkout. Route completed edits
using transcript positions and report all edited checkouts together,
including when Stop runs outside Git.

## 2.1.0

Require a completed edit in the current transcript window before reporting
new findings. Match Mekugi change receipts, successful Codex patches and
Claude edits to Git paths. Include fast-forwarded worktree edits, but do
not attribute arbitrary shell activity or concurrent Git changes to the
session. Skip repeat scans on read-only stops.

## 2.0.0

Rename the hook to `baseline_gate`. Compare existing UI builds with Togi
alongside Kagami, keeping separate baselines for each tool.

## 1.2.0

Filter `newDead` findings in `handleStop` to paths present in `touched` so
repo-wide baseline drift in untouched files does not block a session. Record
`kagami_version` in the stored baseline and silently refresh when the `kagami`
version changes.

## 1.0.0

Capture per-session `kagami dead` and `kagami similar` baselines at
`SessionStart`, report only newly introduced findings at `Stop` while
refreshing the baseline so a subsequent stop without further code edits
succeeds cleanly.
