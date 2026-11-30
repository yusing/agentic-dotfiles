# Kagami static analysis

Use `kagami` in repositories with supported languages (`go`, `rust`, `ts`,
`js`, `svelte`, `just`, `sh`, `md`) to check impact before editing, detect
duplicate logic, and find dead code or broken Markdown references.

## Commands

- **Impact (`blast-radius`):** Run before modifying or removing a shared
  symbol, signature, or cross-language boundary to find callers, callees,
  cross-language bridges, and referencing docs:
  `kagami blast-radius <rel-file> [Symbol]` (`Type.Method` or `Type::method`;
  for Markdown files, `[Symbol]` is optional and accepts `#slug` or heading
  text; add `--direction callers`, `--depth <n>`, `--no-tests`, `--no-docs`, or
  `--include-env`).
- **Duplicate logic (`similar`):** Run before adding a non-trivial helper or
  after refactoring to avoid reimplementing existing code or duplicated docs:
  `kagami similar --path <path-or-glob>` (indexes the full repo and reports
  pairs touching `--path`; tune `--min-similarity`, `--min-nodes`,
  `--cross-lang`, `--strict-literals`, or `--no-docs`).
- **Dead code (`dead`):** Run after removing, replacing, or restructuring code
  or docs to catch unreferenced symbols, unreachable call cycles, orphaned
  docs, broken links/anchors, and stale code refs:
  `kagami dead --path <path-or-glob>` (use `--kinds types`, `docs`, or `all`;
  `--lang md` auto-enables `--kinds docs`; `--scope all` includes test-only
  callers; `--min-confidence resolved` filters heuristic candidates).

## Usage rules

- Scope queries to affected paths with repeatable `--path <path-or-glob>`
  (literal paths containing glob metacharacters such as `[id]` routes match
  literally when present; `dead` and `similar` index the full repo before
  filtering, while `blast-radius` scopes indexing to `--path`). Use
  `--format json` when filtering output programmatically.
- Pass `--scip <index>` when a SCIP index is available for compiler-exact
  edges.
- Verify source before deleting or editing on `Heuristic` edges; dynamic
  dispatch, reflection, or external entry points may belong in
  `.deadcode-allowlist` (or `.kagami.toml`) rather than being deleted.
