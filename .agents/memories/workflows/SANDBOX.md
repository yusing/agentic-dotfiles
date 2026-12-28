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

## Client Execution

- **Local harnesses** (Codex/Mekugi, Claude Code, Antigravity): Work in a local
  git worktree, sync changes to the sandbox to build and test there, and invoke
  the `sbx` CLI directly.
- **Gemini / MCP clients**: Manage and run inside the sandbox via Mekugi MCP
  (`sbx.list`, `sbx.create`, `sbx.start`, `sbx.pause`, `sbx.delete`, and
  `exec({ box })`).
