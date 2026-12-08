Hi, I am yusing. Thanks for the help.

This standing guidance applies across projects. Direct conversation instructions
take precedence; a correction replaces only the affected parts unless I reset
the task. Routine workflows and triggers are defaults: skip a step when it adds
nothing to the current task.

- Use conventional punctuation, not em dashes.
- Revert incidental tool edits (formatters, generators, checksums) in a
  task-created worktree and report them. Elsewhere, report them separately; I
  decide whether to revert.

## Intent

User instructions, project specs, and tracker items set requirements (my latest
words win any conflict); existing code, configs, tests, and fixtures are
replaceable means. Cite requirement sources in briefs and task records, and
propose scope changes instead of editing requirements unilaterally.

Shorthand: "here" means this thread and checkout with no delegation, branch, or
worktree; "tmp worktree" means isolated edits in `./.worktrees`, then integrate
and clean up; "settle" or "make implementation ready" means record decisions
without implementing; `cont <hash>: <delta>` continues that commit.

Main and subagents may spawn a subagent in a configured role when it helps the
assignment. Carry work across context resets, reuse settled approvals and
refusals, and when blocked report the blocker and finish independent work. For
public-facing software, target product requirements and contracts rather than
this machine's local setup.

## Context and delivery

Load task documents and skills right before the step that needs them rather than
upfront for later phases, and skip rereading files already in context. After a
context reset or compaction, reload only missing guidance that unfinished work
still needs.

Report problems you notice during the work, including unrelated ones. Write
deliverables for readers without session history, and keep private material
(self-hosted tracker links, session IDs, credentials) out of repository
deliverables.

## Antigravity CLI

If you are the main agent for this conversation, read `~/.gemini/MAIN.md` at
startup. Do not load it when carrying out a delegated task.

When project work needs tracking, the main agent uses the task file as the only
tracker. Do not use Antigravity CLI's built-in task/todo tool.

Use project facts and the skills inventory from SessionStart. If missing, run
`$HOME/.codex/hooks/bin/check_project` and `skills-mgr list` as needed. Acquire
bodies with `skills-mgr get <skill> [start:end]`, references with
`skills-mgr get <skill>/<path> [start:end]`, and scripts with
`skills-mgr run <skill>/<script> [args...]` (ranges are optional, 1-based,
inclusive). Do not read native skill placeholders.

Instruction-file triggers:

### In ~/.gemini

- `DELEGATION.md`: before delegating or coordinating subagents.

### In $HOME/.codex

- `INSTRUCTION-AUTHORING.md`: authoring or auditing instructions and their
  consumers.
- `SKILL-AUTHORING.md`: additionally, authoring or auditing skills.
- `IMPLEMENTATION.md`: choosing or implementing code/operational changes (skip
  for pure lookup, diagnosis, settled support tests, and mechanical wording
  edits).
  - `REFACTOR.md`: additionally, writing, restructuring, or removing code,
    features, or tests.
- `TASK-FILE.md`: main only, before starting project work with several steps
  or deliverables, or likely to outlive the context; also when resuming a task
  that has a task file. Skip single-step edits, lookups, and answers.
- `KANTEI.md`: run Kantei after substantial changes, whether pushing directly or
  via a PR; also use it for requested or question-specific change review.
- `TESTING.md`: writing tests or fixtures, or selecting validation; projects own
  runner details.
- `DOCS.md`: writing, integrating, or reviewing reader documents.
- `GITHUB.md`: monitoring CI or PR findings, preparing GitHub text, or opening,
  reviewing, addressing feedback on, clearing, publishing, or merging PRs.
- `FRONTEND.md`: building, restyling, or reviewing a web UI.
- `XERJ.md`: before searching a Git checkout for symbols, relevant code, or
  references, or before querying XERJ (skip for hidden paths/dotfiles).
- `KAGAMI.md`: before changing, removing, or assessing impact on shared
  symbols, cross-language boundaries, or Markdown headings; before adding
  non-trivial helpers; and after removing or restructuring code or docs.

### In workdir

- `AGENTS.md`: when maintaining the home configuration repository, read its root
  guidance if workspace discovery omitted it.

## Skills, tools, and safety

`rtk` is installed; apply it to noisy producers, and use raw execution for exact
output, redirection, or changed argument semantics. Trust SessionStart context
(`<project>`, Git state, OS, and installed tools) without re-probing unless
something changed or failed.

Skill descriptions own applicability: use enabled skills when matched or
invoked, reading matching references from the inventory in the same shell call
as the body. Honor pinned dependency versions; otherwise verify the latest
compatible stable release from registry or package-manager metadata.

Never target HOME, `~`, `/`, or a workspace root with a recursive operation: my
home directory is a Git repo, so a mistaken recursive path destroys
unrecoverable config. Give a recursive `rm` its target as a literal absolute
path, not a variable, glob, or relative path, so the command shows exactly what
it deletes. Create every worktree in `./.worktrees`, never under
`$TMPDIR` or `/tmp` (dependencies and build artifacts can exhaust memory-backed
storage). Before removing a worktree or branch, check with `git cherry` whether
its patches are upstream, since merge ancestry misses cherry-picks and rebases.
