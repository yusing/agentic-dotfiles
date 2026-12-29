# main_branch_watch changelog

## 1.0.0

- Initial release.
- Monitors the repository's default branch (`main`, `origin/HEAD`, or `master`)
  across `SessionStart`, `PreToolUse`, `PostToolUse`, and `PostToolUseFailure`
  using pure filesystem ref reads on the unchanged fast path.
- Notifies agents via hook `additionalContext` (or Antigravity `injectSteps`)
  when new commits land on `main` while they are working.
- Suppresses notifications when the current agent session authored the update
  (detected via worktree-branch ancestry or `PreToolUse` git-mutation tracking).
