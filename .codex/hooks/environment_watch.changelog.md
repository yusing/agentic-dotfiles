# environment_watch changelog

## 2.0.0

Merge main_branch_watch and tmp_storage_warn into environment_watch.
Deliver branch changes and resource warnings in one client response.

## 1.5.0

- Distinguish advances, rewrites and rewinds. Count commits exclusive to
  each tip and identify the rewriting session only for a recorded move.
- Show the net file delta for changed trees, prioritizing paths touched
  in the receiving worktree. Include a direct inspection command, not a
  patch. Skip file details and overlap checks for identical trees.

## 1.4.0

- Deliver Antigravity notices before the next model call via
  `PreInvocation` instead of forcing another turn at `Stop`.

## 1.3.0

- Read `HEAD` from the effective tool repository (`toolGitDir`) when a main-rooted session runs a tool in a linked worktree so read-only worktree commands do not claim external commits on `main`.
- Preserve `PreToolUse` snapshots across yielded live command sessions (`hasLiveCommandSession` + `write_stdin`/`wait` polling).
- Isolate session state under `sessions/` so `SessionStart` pruning never removes `landings/` attribution.
- Track Antigravity deferred external ranges explicitly (`pendingRange`) so subsequent self-authored landings are excluded from `Stop` notices.
- Cache `packed-refs` per invocation and unify atomic JSON state writes.

## 1.2.0

- Parse harness-specific tool payloads across Codex/Mekugi (`tool_input.command` string or string array, `cmd`, `code`, `workdir`), Claude (`tool_input.command`), and Antigravity (`toolCall.args.CommandLine`, `Cwd`, and nested MCP `Arguments.code`).
- Deliver Antigravity notifications on `SessionStart` (`injectSteps`) and `Stop` (`decision: "continue"` on `NO_TOOL_CALL`) since Antigravity `PostToolUse` does not accept `additionalContext`, while keeping `PostToolUse` for self-authored landing suppression and attribution.

## 1.1.0

- Record per-repo landing attribution (commit SHA, original session ID, harness
  via `--client`, and Central task ID from local Central session state) when an
  agent lands changes on the default branch.
- Enrich notifications with commit SHA, change summary (commit subject and
  Central task title), Central task ID, original session ID, and harness without
  including diffs or diff excerpts, falling back to `central search` when a
  commit was not recorded locally.

## 1.0.0

- Initial release.
- Monitors the repository's default branch (`main`, `origin/HEAD`, or `master`)
  across `SessionStart`, `PreToolUse`, `PostToolUse`, and `PostToolUseFailure`
  using pure filesystem ref reads on the unchanged fast path.
- Notifies agents via hook `additionalContext` (or Antigravity `injectSteps`)
  when new commits land on `main` while they are working.
- Suppresses notifications when the current agent session authored the update
  (detected via worktree-branch ancestry or `PreToolUse` git-mutation tracking).
