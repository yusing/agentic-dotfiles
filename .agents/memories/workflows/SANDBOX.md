# Docker Cloud Sandbox Workflows (`SBX` / `SBX KEEP`)

Use when `SBX` or `SBX KEEP` is requested (composable with `FULL PR` / `HALF PR`).

## Config

Default kit: `docker.io/yusing/mekugi-dev:latest`. Use `large` for Rust or
heavy builds, `medium` otherwise.

Keep Rust CAS on the sandbox disk. Do not create or mount a cloud volume
for it: the default volume had only 82 MiB free. Use `SBX KEEP` to reuse
cached artifacts across sessions in the same sandbox.

## Triggers

- **`SBX`** (ephemeral): Create a fresh Docker Cloud Sandbox, run build/test
  work inside it, push/PR, and delete the sandbox once complete.
- **`SBX KEEP`** (reusable): Check existing sandboxes first (start if paused,
  or create if absent), run work inside it, and pause it when done.

For both modes, keep the host responsive through commit, merge, push and
cleanup. Never compile, build or run heavy work on the host, even in the
background. Keep local work to lightweight edits, inspection, signing,
Git operations and incremental sync. Run installs, tests, broad scans,
code generation and other costly work in the sandbox. Reuse results for
unchanged inputs instead of repeating expensive checks on return.

Before running a local command, check what it can trigger, including
configured Git hooks and the scripts they call. If a commit hook or other
step might build or do heavy work, run it in the sandbox against the exact
inputs (the staged snapshot for commit checks). Preserve required checks
and signing. If you can't finish without local heavy work, stop that step
and report the blocker rather than falling back to the host.

## Client Execution

- **Local harnesses** (Codex/Mekugi, Claude Code, Antigravity): Work in a local
  git worktree, sync changes to the sandbox to build and test there, and invoke
  the `sbx` CLI directly.
- **Gemini / MCP clients**: Manage and run inside the sandbox via Mekugi MCP
  (`sbx.list`, `sbx.create`, `sbx.start`, `sbx.pause`, `sbx.delete`, and
  `exec({ box })`).
