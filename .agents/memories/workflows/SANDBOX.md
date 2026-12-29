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
  (5-minute grace window). Working commands like `exec`, `git` and
  `kantei` cancel the timer. Named recipes renew it; `status` and
  `recipes` leave it alone. Use `down --now` to delete immediately.
- **`SBX KEEP`** (reusable): Reuse an existing sandbox (wake if stopped, or
  create with `--on-timeout stop`), run work inside it, and stop it when done
  (`sbx-wt down` or `sbx --cloud stop`).

For both modes, keep the host responsive through commit, merge, push, and
cleanup. Never compile, build, or run heavy work on the host, even in the
background. Keep local work to lightweight edits, inspection, GPG signing,
Git operations, and incremental sync. Run installs, tests, broad scans,
code generation, and other costly work in the sandbox. Reuse results for
unchanged inputs instead of repeating expensive checks on return.

Check indirect work too, especially Git hooks. If a step requires heavy
host work, report the blocker instead of falling back to the host.

## Client Execution

Local harnesses (Codex/Mekugi, Claude Code, Antigravity) edit a local
worktree. Run `sbx-wt up` once (add `--large` for Rust, `--keep` for KEEP).
It preps the harness tools and mirrors the worktree to the sandbox with
a shallow Git boundary at the starting commit.

- `sbx-wt exec 'just fmt && just test'` or `sbx-wt exec cargo test` sends
  current files and returns generated changes, including deletions.
  Ignored caches stay remote. No push, tar, cp or patch step.
- `sbx-wt git add <paths>`, then `sbx-wt git commit -S -m '...'`.
  Git selects the index and signs locally. Commit hooks run in SBX;
  pre-commit and message checks can reject a commit. A post-commit
  error cannot undo it. Check HEAD before retrying. Use ordinary
  local Git for upstream operations. Pre-commit edits to staged paths and
  declared `hookOutputs` are included automatically. Review unexpected
  additions with `git diff --cached` before retrying.
- Use `sbx-wt kantei run ...` with the flags in [KANTEI.md](KANTEI.md).
  It syncs first, then runs locally with host credentials and history.
  `sbx-wt exec kantei run ...` works too. Quoted shell scripts still
  run remotely.
- `sbx-wt recipes` lists project shortcuts. `sbx-wt <recipe> [args...]`
  runs the declared Make, Just or Shadowtree target. Check
  `.sbx-wt.json` for returned artifact files and any trusted `local`
  target before running. Recipes with a local target reject sandbox
  source edits. Mekugi's `sbx-wt install` is for the user, not an
  agent validation step.
- On divergence, preserve both versions. Inspect `sbx-wt status` and
  the sandbox before resolving the conflict. `sbx-wt pull <paths...>`
  overwrites local paths; `sbx-wt push --force` overwrites remote edits.
  Use `sbx --cloud` directly only for one-off inspection or recovery.

- **Gemini / MCP clients**: Manage and run inside the sandbox via Mekugi MCP
  (`sbx.list`, `sbx.create`, `sbx.start`, `sbx.stop`, `sbx.delete`, and
  `exec({ box })`).
