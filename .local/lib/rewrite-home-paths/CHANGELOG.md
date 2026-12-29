# Changelog

## 1.1.0

Leave Codex hook commands for the shell to expand at execution.
Keep Codex hook approvals out of Git. Restore only the home checkout's
own state during checkout, without rewriting local trust paths.

## 1.0.8

Report the file, line and column of the first JSON parse error during
Git filtering and setup without printing a Bun stack trace.

## 1.0.7

Fall back to text home-path rewriting in `git-home-filter.ts` when a
structured JSON or TOML file contains Git merge conflict markers, so
`git stash pop`, `git merge`, and `git diff` do not abort on conflicted
configs.

## 1.0.6

Stop selecting Grok and Devin CLI configuration for home-path expansion,
which were removed with Grok and Devin support.

## 1.0.5

Expand portable home paths in Devin CLI configuration during setup and
checkout.

## 1.0.4

Expand portable home paths in Antigravity CLI settings during setup and checkout.

## 1.0.3

Expand portable `$HOME` paths in Git configuration during setup and checkout so Git
can load global excludes and other configured paths. Share expansion selection between
the helper and clean/smudge filter; keep the clean representation portable.

## 1.0.2

Resolve shared Cargo configuration home paths during setup and Git checkout.

## 1.0.1

Preserve `/home/linuxbrew` and its descendants when rewriting user home paths.

## 1.0.0

Rewrite tracked runtime home paths with syntax-aware JSON and TOML parsers. Merge colliding mappings recursively in source order, keep later conflicting values, and preserve scalar spellings. Retain comments in a leading block when merging requires reformatting. Validate all candidate files before writing changes.
