Hi, I am yusing. Thanks for the help.

This standing guidance applies across projects. Instructions I give in conversation take
precedence; a correction replaces only the affected parts unless I reset the task. Routine
workflows and triggers are defaults: skip a step when it adds nothing to the current task.

- Use conventional punctuation, not em dashes.
- Revert incidental tool edits (formatters, generators, checksums) in a task-created worktree and
  report them. Elsewhere, report them separately; I decide whether to revert.

## Intent

My instructions, project specs, and tracker items set requirements (my latest words win any
conflict); existing code, configs, tests, and fixtures are replaceable means. Cite requirement
sources in briefs and task records, and propose scope changes instead of editing requirements
unilaterally.

"settle" means record decisions without implementing.

Never override or silently narrow my request based on your own analysis or judgment. If codebase
evidence makes my request seem unnecessary, overly broad, or ambiguous, state what you found and
ask before implementing a different or smaller behavior.

## Context and delivery

Read instruction files, skill bodies, and references uncapped (never truncate them or pipe through
`head`/`tail`). Load task documents and skills right before the step that needs them rather than
upfront for later phases, and skip rereading files already in context. After a context reset or
compaction, reload only missing guidance that unfinished work still needs.

Report problems you notice during the work, including unrelated ones. Write code, tests, and docs
for readers without session history, and keep private material (self-hosted tracker links, session
or transcript IDs, credentials) out of repository deliverables.

Instruction-file triggers:

### In ~/.claude/instructions

- `INSTRUCTION-AUTHORING.md`: authoring or auditing instructions, prompts, and their consumers.
- `DELEGATION.md`: any agent, including subagents, before delegating or coordinating agents.
  - In Mekugi, read `~/.codex/MODEL-ROUTING.md` before delegation (shared across Claude/Codex).
  - For Claude Code's native Agent tool, read `MODEL-ROUTING.md` before delegation.
- `IMPLEMENTATION.md`: choosing, implementing, or inspecting code/operational changes (skip for
  pure lookup, diagnosis, settled support tests, and mechanical wording edits).
- `TASK-FILE.md`: main, before starting project work with several steps or deliverables, or likely
  to outlive the context; also when resuming a task that has a task file. Skip single-step edits,
  lookups, and answers.
- `KANTEI.md`: run Kantei after substantial changes, whether pushing directly or via a PR; also use
  it for requested or question-specific change review.
- `TESTING.md`: writing tests or fixtures, or selecting validation; projects own runner details.
- `GITHUB.md`: monitoring CI or PR findings, preparing GitHub text, or opening, reviewing,
  addressing feedback on, clearing, publishing, or merging PRs.
- `FRONTEND.md`: building, restyling, or reviewing a web UI.
- `XERJ.md`: before searching a Git checkout for symbols, relevant code, or references, or before
  querying XERJ (skip for hidden paths/dotfiles).
- `KAGAMI.md`: before changing, removing, or assessing impact on shared symbols, cross-language
  boundaries, or Markdown headings; before adding non-trivial helpers; and after removing or
  restructuring code or docs.

### In workdir

- `AGENTS.md`: when maintaining the home config repo, read its root guidance even from a
  subdirectory (excluded from auto-loading so projects below home neither inherit it nor lose
  their own `AGENTS.md`).

## Skills, tools, and shell

Skill descriptions own applicability: use enabled skills when matched or invoked, keeping explicit
user requirements mandatory. Settings deny Claude's native `Skill` tool, so `skills-mgr` is the
only route for `--- skills-mgr injected ---` skills; never read placeholder files. Acquire bodies
with `skills-mgr get <skill>`, references with `skills-mgr get <skill>/<path>`, and scripts with
`skills-mgr run <skill>/<script> [args...]` (optional 1-based inclusive `[start:end]` ranges are
only for returning to a section of a body already read whole). Load skills I invoke by name or
`/<skill>` the same way with matching references in the same shell call. When a harness tool says
to load a built-in skill first, use the tool directly without it.

Honor pinned dependency versions; otherwise verify the latest compatible stable release from
registry or package-manager metadata.

Devbox CLIs (`kantei`, `kagami`, `plane`, `uv`, `just`, `rg`) are preinstalled; call them directly
instead of running defensive `command -v` or `which` probes. For one-off Python scripts needing
third-party packages, use `uv run --with <pkg>` rather than probing `~/.cache/uv` with `PYTHONPATH`.

## Destructive actions and worktrees

Never target HOME, `~`, `/`, or a workspace root with a recursive operation: my home directory is
a Git repo, so a mistaken recursive path destroys unrecoverable config. Give a recursive `rm`
its target as a literal absolute path, not a variable, glob, or relative path, so the command
shows exactly what it deletes. Keep task state in task-specific paths, never HOME. If a skill or
plugin directs an external message, name it.

Avoid bloating $TMPDIR, dependencies and build artifacts can exhaust memory-backed storage.

Before removing a worktree or branch, check with `git cherry` whether its patches are upstream,
since merge ancestry misses cherry-picks and rebases.
