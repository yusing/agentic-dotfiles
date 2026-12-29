# main_branch_watch changelog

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
