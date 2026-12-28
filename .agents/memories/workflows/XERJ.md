# XERJ codebase navigation

Use XERJ for unfamiliar indexed code. Go straight to `rg` for known
strings, regexes or exhaustive searches. Use `rg --hidden` in the home
configuration checkout and for hidden paths even when tracked.

For indexed code, use the hook's prefix and query the read-only MCP directly:
`xerj_def` for a known symbol, `xerj_search` for ranked passages, or
`xerj_references` for exact identifier mentions (not a call graph). Keep the
result limit and word budget small. Batch independent passage queries with
`xerj_batch_search`. If your client defers MCP tools (e.g. Claude Code's
`ToolSearch`), load the `xerj_*` tools before falling back to `rg`.

Use `xerj_map` if the prefix is unknown, to investigate coverage or freshness,
or before writing query DSL. Don't lead with a map call when the hook already
supplied the prefix. For CLI fallback, pass that prefix to `xerj search` or
`xerj def`; use `xerj status --prefix <prefix>` to diagnose freshness and
`xerj autoindex map` (no folder) only when you need to discover the prefix.

Verify relevant source before editing. If a hit is stale or the index is
missing, building, unavailable, or doesn't cover the path, use targeted source
search instead of waiting or polling. A zero-hit result doesn't prove absence.
Hooks own indexes; use the hook's diagnostics path to investigate failures.
