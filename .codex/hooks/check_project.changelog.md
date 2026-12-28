# Changelog

## 1.5.0

Drop the read-only VCS instruction for plain Git repositories so CORE.md's
commit-by-default policy applies without conflict; keep the read-only guard for
SVN and mixed Git+SVN working copies.

## 1.4.0

Parse and emit a compact `recipes:` line (up to 20 public recipes) directly from
`.shadowtree.toml` or `justfile`/`Justfile` in-process so agents see exact recipe
names at session start without running a discovery command or guessing flags.

## 1.3.0

Read `go_version` from `go.work` when the directory has no `go.mod`, so Go
workspace roots report their version instead of `unknown`. Omit the line when
neither manifest exists.

## 1.2.1

Honor exact `MEKUGI_ENVIRONMENT_FACTS=1` as `--without-git` when Mekugi
supplies environment facts. Keep VCS write-authorization instructions even
when the redundant Git fact line is omitted.

## 1.2.0

Include the current branch in the existing Git VCS and submodule labels:
`git@branch@<HEAD>` and `path@branch@<HEAD>`. Unborn branches have no
commit suffix; detached checkouts retain their SHA-only labels. Branches
follow each checkout, including linked worktrees and nested submodules.

## 1.1.0

List nested Git submodules under `submodules:` when any exist. Each entry is
the path from the repository root, plus `@` and the 8-character HEAD prefix
when that checkout has a commit. `--without-git` still prints the list.
The VCS line also carries the worktree's own Git HEAD and SVN revision:
`git@` plus that same prefix, and `svn@r` plus the revision from
`svn info --show-item revision`. A missing commit or revision leaves that
side's token unadorned.

## 1.0.1

Wrap the report in `<project>` fences. Omit `project_instructions: |` when
neither VCS nor a task runner adds an instruction.

## 1.0.0

Initial scriptc-compiled TypeScript release of project VCS, task-runner, and language detection.
