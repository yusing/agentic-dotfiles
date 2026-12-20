# Docker Cloud Sandbox Workflows (`SBX` / `SBX KEEP`)

Use when `SBX` or `SBX KEEP` is requested (composable with `FULL PR` / `HALF PR`).

## Config

Default image `docker.io/yusing/mekugi-dev:latest`, `size: "large"` for Rust or heavy
builds, `"medium"` otherwise.

## Triggers

- **`SBX`** (ephemeral): Create a fresh Docker Cloud Sandbox, run build/test work inside it, push/PR, and
  delete the sandbox once complete.
- **`SBX KEEP`** (reusable): Check existing sandboxes first (start if paused,
  or create if absent), run work inside it, and pause it when done.

## Client Execution

- **Local harnesses** (Codex/Mekugi, Claude Code, Antigravity): Work in a local
  git worktree, sync changes to the sandbox to build and test there, and invoke
  the `sbx` CLI directly.
- **Gemini / MCP clients**: Manage and run inside the sandbox via Mekugi MCP
  (`sbx.list`, `sbx.create`, `sbx.start`, `sbx.pause`, `sbx.delete`, and
  `exec({ box })`).
