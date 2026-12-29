# Docker Cloud Sandbox (`SBX` / `SBX KEEP`)

Edit in the local worktree. `sbx-wt` syncs automatically, including generated
changes and deletions. Ignored caches stay remote. No manual transfers.

- Start: `sbx-wt up`. Add `--large` for Rust or heavy builds and `--keep` for
  `SBX KEEP` to reuse the sandbox and its caches across sessions.
- Run: `sbx-wt exec cargo test` or `sbx-wt exec 'just fmt && just test'`.
  Keep builds, tests, installs, code generation and heavy scans in SBX.
  Leave `CARGO_BUILD_JOBS` unset and Rust CAS on the sandbox disk.
  Reuse unchanged results. Report blockers instead of building locally.
- Stage: `sbx-wt git add <paths>`. To isolate formatting on files you intend
  to commit in full, stage them first, run the formatter in SBX, inspect
  `git diff` locally, then stage the result. No patch files needed.
- Commit: `sbx-wt git commit -S -m '...'`. Hooks run in SBX; Git signs locally.
  Review hook additions with `git diff --cached`. Check HEAD before retrying
  a post-commit error. Use local Git for upstream operations.
- Review: `sbx-wt kantei run ...` with the flags in [KANTEI.md](KANTEI.md).
  It syncs, then runs locally. Use `--working-tree` for all pending edits
  or `--staged` for the index. Quoted shell scripts still run remotely.
- Recipes: `sbx-wt recipes` lists Make, Just and Shadowtree shortcuts.
  Check `.sbx-wt.json` for returned artifacts and trusted local targets.
  Run `sbx-wt <recipe> [args...]`. Mekugi's `sbx-wt install` is user-only.
- Finish: `sbx-wt down` stops KEEP or schedules deletion in five minutes.

On conflicts, preserve both versions. Inspect `sbx-wt status` and see
`sbx-wt --help` for recovery.

Gemini / MCP clients use Mekugi MCP: `sbx.list`, `sbx.create`, `sbx.start`,
`sbx.stop`, `sbx.delete` and `exec({ box })`.
