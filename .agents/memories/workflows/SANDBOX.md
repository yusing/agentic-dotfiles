# Docker Cloud Sandbox Workflows (`SBX` / `SBX KEEP`)

Use when `SBX` or `SBX KEEP` is requested (composable with `FULL PR` /
`HALF PR`).

## Config

Default kit: `docker.io/yusing/mekugi-dev:latest`. Use `--large` (`large`)
for Rust or heavy builds, `medium` otherwise. Default TTL is `4h`. Leave
`CARGO_BUILD_JOBS` unset. Keep Rust CAS on the sandbox disk; use `SBX KEEP`
to reuse cached artifacts across sessions in the same sandbox.

## Triggers

- **`SBX`** (ephemeral): Create a fresh sandbox (`--on-timeout delete`), run
  build/test work inside it, push/PR, and schedule deletion with `sbx-wt down`
  (5-minute grace window so follow-up corrections reuse the warm sandbox; any
  subsequent `sbx-wt` command cancels the timer, or pass `--now` to delete
  immediately).
- **`SBX KEEP`** (reusable): Reuse an existing sandbox (wake if stopped, or
  create with `--on-timeout stop`), run work inside it, and stop it when done
  (`sbx-wt down` or `sbx --cloud stop`).

For both modes, keep the host responsive through commit, merge, push, and
cleanup. Never compile, build, or run heavy work on the host, even in the
background. Keep local work to lightweight edits, inspection, GPG signing,
Git operations, and incremental sync. Run installs, tests, broad scans,
code generation, and other costly work in the sandbox. Reuse results for
unchanged inputs instead of repeating expensive checks on return.

Before running a local command, check what it can trigger, including
configured Git hooks and the scripts they call. For repos supporting
`MEKUGI_SBX=1` (such as Mekugi's `.githooks/pre-commit`), run commits with
`MEKUGI_SBX=1 git commit ...` so the staged snapshot runs in the bound
sandbox while GPG signing stays local. Otherwise run commit checks in the
sandbox against the staged snapshot. If you cannot finish without local heavy
work, stop that step and report the blocker rather than falling back to host.

## Client Execution

- **Local harnesses** (Codex/Mekugi, Claude Code, Antigravity): Work in a
  local git worktree and use `sbx-wt` (`up`, `push`, `exec <cmd...>`,
  `pre-commit`, `pull <path...>`, `down [--now]`). Pass a single quoted
  shell string to `sbx-wt exec` (such as `sbx-wt exec 'cargo test && clippy'`)
  or direct argv tokens; no `--` or `bash -lc` wrapper is needed. `sbx-wt up`
  syncs `kantei`,
  `kagami`, and `togi` during prep (`mekugi-sync-harness-tools`) and uploads
  incremental Git-native snapshots into `$HOME/workspace`. Use raw
  `sbx --cloud` CLI directly only for one-off inspection (`ls`, `inspect`,
  `rm --force`, `stop`).
- **Gemini / MCP clients**: Manage and run inside the sandbox via Mekugi MCP
  (`sbx.list`, `sbx.create`, `sbx.start`, `sbx.stop`, `sbx.delete`, and
  `exec({ box })`).
