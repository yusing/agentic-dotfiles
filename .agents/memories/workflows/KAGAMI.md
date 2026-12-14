# Kagami static analysis

Use `kagami` in repositories with supported languages (`go`, `rust`, `ts`,
`js`, `svelte`, `just`, `sh`, `md`) to check impact before editing, detect
duplicate logic, and find dead code or broken Markdown references.

## Commands

- **Impact (`blast-radius`):** Run before modifying or removing a shared
  symbol, signature, or cross-language boundary to find callers, callees,
  cross-language bridges, and referencing docs:
  `kagami blast-radius <rel-file> [Symbol]` (`[Symbol]` is optional — omitting
  it runs file-level blast radius across all defined symbols for code files or
  `<doc>` for Markdown; accepts `Type.Method`, `Type::method`, or for Markdown
  `#slug` / heading text). Add `--direction callers`, `--depth <n>`,
  `--no-tests`, `--no-docs`, `--no-cross-lang`, `--include-env`, or
  `--limit <n>`.
- **Duplicate logic (`similar`):** Run before adding a non-trivial helper or
  after refactoring to avoid reimplementing existing code or duplicated docs:
  `kagami similar --path <path-or-glob>` (indexes the full repo and reports
  pairs touching `--path`; tune `--min-similarity`, `--min-nodes`,
  `--cross-lang`, `--strict-literals`, `--no-docs`, or `--limit <n>`).
- **Dead code (`dead`):** Run after removing, replacing, or restructuring code
  or docs to catch unreferenced symbols, unreachable call cycles, orphaned
  docs, broken links/anchors, and stale code refs:
  `kagami dead --path <path-or-glob>` (defaults to `--kinds code` covering
  callables, types, consts, vars, and Rust struct fields/enum variants; use
  `--kinds callables`, `types`, `docs`, or `all`; `--lang md` auto-enables
  `--kinds docs`, and mixing `md` with other
  languages auto-enables `--kinds all`; `--scope all` includes test-only
  callers; `--min-confidence resolved` filters heuristic candidates;
  `--no-clusters` excludes unreachable cycles).

## Usage rules

- Scope queries to affected paths with repeatable/multi-value `--path <path-or-glob>...`
  (accepts both `--path a --path b` and `--path a b c`; for `blast-radius`,
  place `--path` before `blast-radius` or after `<rel-file> [Symbol]`;
  literal paths containing glob metacharacters such as `[id]` routes match
  literally when present; `dead` and `similar` index the full repo before
  filtering, while `blast-radius` scopes indexing to `--path`). Use
  `--format json` when filtering output programmatically (Markdown locations
  report `file:start-end` spans for multiline symbols; JSON includes `span`).
- Targeting a nested git worktree (such as under `./.worktrees/`) or submodule
  via `--path` or `blast-radius <file>` automatically re-roots analysis,
  `.kagami.toml`, `.deadcode-allowlist`, and `.kagami/` cache to that checkout
  and rebases output paths relative to it. Do not mix targets across multiple
  git roots in one invocation; pass `--root` or run `kagami` separately per
  root.
- Pass `--scip <index>` when a SCIP index is available for compiler-exact
  edges.
- Verify source before deleting or editing on `Heuristic` edges; dynamic
  dispatch, reflection, or external entry points may belong in
  `.deadcode-allowlist` (or `.kagami.toml`) rather than being deleted.
