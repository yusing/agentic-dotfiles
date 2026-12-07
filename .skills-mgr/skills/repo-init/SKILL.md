---
name: repo-init
description: Move prose agent rules into fast local mechanical checks, trim AGENTS.md to non-discoverable landmines, and configure lightweight .kantei.toml review settings.
disable-model-invocation: true
---

# Repo init

Encode repository lessons in structure rather than prose so autonomous runs loop against fast,
deterministic local checks instead of Markdown rules. Idempotent: preserve valid existing checks,
replace enforceable prose with mechanical checks, and skip anything that duplicates mature
workflows or slows down reviews.

## 1. Audit mechanics and prose

Read manifests, lockfiles, `.gitignore`, linter/compiler configs, hooks (`.githooks/`,
`.pre-commit-config.yaml`), CI workflows, task runners (`justfile`, `Makefile`, `package.json`),
and existing instructions (`AGENTS.md`, `CONTEXT-*.md`).

Map what is already enforced mechanically (linters, typecheckers, import/boundary tests, schema
or snapshot checks, path-scoped runners like `just affected`) against what exists only as prose
or is missing. Note host/ABI constraints and gitignored build artifacts. Run only fast candidate
commands; do not run multi-minute cold workspace builds just to benchmark them.

## 2. Move prose into fast local checks

- Convert recurring failure modes or enforceable prose rules into native mechanical checks
  (linter/compiler rules, boundary or schema-drift tests, deterministic verification scripts) so
  agents can loop on them locally in seconds.
- **When the repo lacks a fast local verification workflow**, wire a single fast entry point
  (`just verify` or the repo's task runner) covering linting, fast unit/integration tests, and a
  real consumer smoke check (CLI, HTTP health, or built UI) if existing tests do not already
  exercise that consumer path.
- **When the repo already has deliberate path-scoped verification** (e.g. `just affected`) and
  focused recipes, reuse or extend them instead of adding a slower monolithic `verify` wrapper or
  duplicating existing consumer tests.

## 3. Trim `AGENTS.md` to non-discoverable landmines

Delete prose rules that are already (or newly) enforced by types, linters, boundary checks,
hooks, or CI. Omit global standing rules, directory trees, and commands already obvious from
manifests or task runners. Create or keep a root `AGENTS.md` only for genuine non-discoverable
landmines and invariants (container UID/volume permissions, ABI/toolchain pins, required build
order, generated-file owners, product scope boundaries).

## 4. Configure lightweight `.kantei.toml` for review

Create or update `.kantei.toml` at the repository root for review signal, not heavy CI reruns:

- `[diff]`: `exclude_globs` for lockfiles, generated artifacts, and noisy snapshots.
- `[kagami]`: only when non-default `exclude_globs` (e.g. vendor or unused upstream trees),
  `scip_files`, or `cross_lang_similar` settings are needed.
- `[ui]`: only when a web frontend exists and can boot locally (`command`, `ready_url`,
  `ready_timeout_secs`, `routes`).
- `[[static_gates.checks]]`: **optional and strictly fast** (`name`, `command`, `paths`,
  `timeout_secs`, `blocking = true`). `kantei` runs static gates in a fresh detached worktree
  (`./.worktrees/kantei-gates-*`) without gitignored caches (`.venv`, `node_modules`, `target`,
  built libraries) inside its review timeout budget. Add a gate only when it runs in seconds from
  a cold worktree and catches defects not already gated by local hooks/runners. Omit heavy
  cold-rebuild suites (e.g. large Rust workspaces) and redundant test reruns; a `.kantei.toml`
  without `[[static_gates.checks]]` is valid and preferred whenever gates would slow reviews.

## 5. Verify what changed

1. Run any new or modified local checks/recipes in the main checkout and report actual commands
   and results.
2. If `.kantei.toml` defines `[[static_gates.checks]]` or `[ui]`, create a temporary detached
   worktree in `./.worktrees/repo-init-verify` at `HEAD`, copy uncommitted bootstrap files into
   it, verify those configured commands there, and remove the temporary worktree immediately.
3. Leave changes uncommitted unless the user asked to commit.
