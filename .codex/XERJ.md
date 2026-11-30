# XERJ codebase navigation

Use XERJ when the Git checkout has a current index. Use the prefix reported
by the session hook, or match the checkout root in the catalog.

Prefer the read-only MCP tools. Use `xerj_map` to find the checkout's prefix
or check its indexed revision, `xerj_search` for code passages, `xerj_def`
for definitions, and `xerj_references` for references.

If MCP is unavailable, use `xerj autoindex map` without a folder to find the
prefix. Pass it with `--prefix` to `xerj status` for freshness and to
`xerj search` or `xerj def` for navigation.

Verify relevant source before editing. If the index is missing, stale,
unavailable, or does not cover the path, use targeted source search.
Hooks build and refresh indexes; agents only query them.
