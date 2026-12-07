---
name: repo-init
description: Bootstrap or refresh a repository's mechanical verification harness (.kantei.toml static gates, verify entry point, and minimal non-discoverable AGENTS.md invariants).
disable-model-invocation: true
---

# Repo init

Bootstrap or refresh deterministic verification for the current repository so autonomous runs can
loop against mechanical gates instead of prose rules. Idempotent: preserve valid existing checks
and tighten or fix broken ones.

## 1. Inspect empirically

Read the repository's manifests, lockfiles, `.gitignore`, build scripts, container files, and
existing task runners (`justfile`, `Makefile`, `package.json`, `pyproject.toml`, `Cargo.toml`,
`go.mod`, `compose.yaml`). Run the candidate lint, typecheck, test, and build commands locally
before writing config. Note any host/ABI constraints (e.g. pinned interpreter, native extension
build step, offline lockfile flags) and gitignored build artifacts.

## 2. Author `.kantei.toml`

Create or update `.kantei.toml` at the repository root using the supported schema:

- `[diff]`: `exclude_globs` for generated artifacts, snapshots, or lockfiles that add review noise.
- `[[static_gates.checks]]`: path-scoped mechanical checks (`name`, `command`, `paths`,
  `timeout_secs`, `blocking = true`) for linting, typechecking, compilation, and fast tests.
- `[kagami]`: only when non-default `exclude_globs`, `scip_files`, or `cross_lang_similar`
  settings are needed.
- `[ui]`: only when a web frontend exists and can boot locally (`command`, `ready_url`,
  `ready_timeout_secs`, `routes`).

Design every static gate command to succeed inside `kantei`'s fresh detached worktree
(`./.worktrees/kantei-gates-*`), where gitignored directories (`.venv`, `node_modules`,
`target`, built native libraries) do not exist unless the command creates or resolves them.

## 3. Wire a single `verify` entry point

Add or update one fast local entry point (`just verify` in `justfile`, or the repo's existing
task runner) that runs linting, unit/integration tests, and a real consumer smoke check (CLI
command, HTTP health/smoke path, or built UI check). Keep it fast enough to run on every change.

## 4. Write minimal `AGENTS.md` (only when needed)

Create or trim a root `AGENTS.md` only if the repository has non-discoverable landmines or
invariants (container UID/volume permissions, ABI/toolchain pins, required native build order,
generated-file owners). Omit global standing rules, directory trees, and anything already clear
from manifests or the `verify` recipe.

## 5. Prove every gate in a clean detached worktree

Before finishing:

1. Create a temporary detached worktree in `./.worktrees/repo-init-verify` at `HEAD`, copy any
   uncommitted bootstrap files into it, and run every `[[static_gates.checks]]` command there.
2. Remove the temporary worktree immediately after verification.
3. Run the local `verify` entry point in the main checkout and report actual commands and results.
4. Leave changes uncommitted unless the user asked to commit.
