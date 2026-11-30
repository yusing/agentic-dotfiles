# Kagami static analysis

Use `kagami` in repositories with supported languages (`go`, `rust`, `ts`,
`js`, `svelte`, `just`, `sh`) to check impact before editing, detect duplicate
logic, and find dead code.

## Commands

- **Impact (`blast-radius`):** Run before modifying or removing a shared
  symbol, signature, or cross-language boundary to find callers, callees, and
  cross-language bridges that a change in A could break in B:
  `kagami blast-radius <rel-file> <Symbol>` (`Type.Method` or `Type::method`;
  add `--direction callers`, `--depth <n>`, `--no-tests`, or `--include-env`).
- **Duplicate logic (`similar`):** Run before adding a non-trivial helper or
  after refactoring to avoid reimplementing existing logic:
  `kagami similar --path <glob>` (tune `--min-similarity`, `--min-nodes`, or
  `--cross-lang`).
- **Dead code (`dead`):** Run after removing, replacing, or restructuring code
  to catch unreferenced symbols and unreachable call cycles:
  `kagami dead --path <glob>` (use `--kinds all` to include dead types,
  consts, and vars; `--scope all` to include test-only callers).

## Usage rules

- Scope queries to affected paths with repeatable `--path <glob>` and use
  `--format json` when filtering output programmatically.
- Pass `--no-cache` in read-only roles or read-only checkouts so `kagami`
  does not write `.kagami/cache.json`.
- Pass `--scip <index>` when a SCIP index is available for compiler-exact
  edges.
- Verify source before deleting or editing on `Heuristic` edges; dynamic
  dispatch, reflection, or external entry points may belong in
  `.deadcode-allowlist` (or `.kagami.toml`) rather than being deleted.
