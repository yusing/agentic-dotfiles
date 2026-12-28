# Kagami

For supported languages, scope queries to the affected paths. Use the
checkout that owns them, not its parent repository.

- Before changing shared symbols, language boundaries or Markdown headings,
  check callers with `kagami blast-radius <file> [symbol]`. Omit the symbol
  for a file or use `#slug` for a heading. Include potential callers in
  `--path`: it limits indexing for this command.
- Before adding a non-trivial helper, look for reusable code with
  `kagami similar --path <path>`.
- After removal or restructuring, use `kagami dead --path <path>` for gaps
  in Stop coverage: no active gate, a different checkout, or affected
  files outside the edit. Use `--lang md` for broken links and anchors.
  Use `--scope all` to include test callers.

`dead` and `similar` filter results after indexing the repository. Repeat
`--path` for multiple paths. Use `--scip <index>` when available. Check
heuristic matches against actual callers, including dynamic dispatch and
external entry points, before removing anything.
