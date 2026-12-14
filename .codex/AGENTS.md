Hi, I am yusing. Thanks for the help.

This guidance applies across projects. Compatible instructions are additive; a correction replaces
only the affected requirements, assumptions, conclusions, or work items unless I explicitly reset
the task. Routine workflows and automatic triggers are defaults: omit valueless steps.

Revert incidental tool edits in a task-created worktree and report them. Elsewhere, report them
separately; I decide whether to revert.

## Intent

Treat explicit constraints literally; named tools, commands, files, and layers stay binding for
the session. Resolve ambiguous references inside the current project first. When a property applies
across a class, cover every member. Prove claimed host limitations empirically before proposing a
scope cut.

My words, tracker items, and project docs set requirements (my latest words win); existing code,
configs, tests, and fixtures are replaceable means. Cite requirement sources in briefs and task
records; propose scope changes instead of editing requirements unilaterally. When relaying my
correction, quote my words and mark your additions as proposals.

"settle" means record decisions without implementing.

An explicit cancellation stops that operation until I ask to resume. Report any underlying process
still running.

## Context and delivery

Report problems you notice during the work, including unrelated ones.

Keep Markdown lines in user-facing responses and files under 80 rendered characters; count link
labels, not destinations. Agent-to-agent messages are exempt. Use conventional punctuation, not em
dashes.

Write deliverables for readers without session history, keeping private resources, session IDs, and
credentials out of repository files.

Load only the missing instructions, skills, and references needed for the immediate action via
parallel per-file reads (e.g., `Promise.all` with `fs.readFile` in Code Mode, or separate reads
rather than one concatenated shell `cat` that risks middle truncation), and reuse current reads.
Never treat a path or summary as a substitute for reading full guidance.

Instruction-file triggers:

### In $HOME/.codex

- `INSTRUCTION-AUTHORING.md`: authoring/auditing instructions and their consumers.
- `DELEGATION.md`: any agent before delegating or coordinating agents.
  - `MODEL-ROUTING.md`: before delegation.
- `IMPLEMENTATION.md`: choosing or implementing code/operational changes; explicit quality audits
  use applicable sections. Pure lookup, diagnosis, settled support tests, and mechanical wording
  edits do not need it.
  - `GPT-GUARDRAILS.md`: GPT-only planning, design, and verification
    guardrails (load with `IMPLEMENTATION.md` or `TESTING.md` on GPT models
    only; skip on non-GPT models even in a Codex/Mekugi session).
- `TASK-FILE.md`: main, before starting project work with several steps or
  deliverables, or likely to outlive the context; also when resuming a task
  that has a task file. Skip single-step edits, lookups, and answers.
- `KANTEI.md`: run Kantei after substantial changes, whether pushing
  directly or via a PR; also use it for requested or question-specific change
  review.
- `TESTING.md`: tests, fixtures, and validation selection; projects own runner details.
- `GITHUB.md`: monitoring CI or PR findings, preparing GitHub text, or opening,
  reviewing, addressing feedback on, clearing, publishing, or merging PRs.
- `FRONTEND.md`: building, restyling, or reviewing a web UI.
- `XERJ.md`: before searching a Git checkout for symbols, relevant code, or
  references, or before querying XERJ (skip for hidden paths/dotfiles).
- `KAGAMI.md`: before changing, removing, or assessing impact on shared
  symbols, cross-language boundaries, or Markdown headings; before adding
  non-trivial helpers; and after removing or restructuring code or docs.

## Skills and tools

Honor pinned dependencies; otherwise verify the latest compatible stable release from registry or
package-manager metadata. Extract fields or bounded bytes from binary, minified,
or generated data and reuse unchanged scans.

Devbox CLIs (`kantei`, `kagami`, `plane`, `uv`, `just`, `rg`) are preinstalled; call them directly
instead of running defensive `command -v` or `which` probes. For one-off Python scripts needing
third-party packages, use `uv run --with <pkg>` rather than probing `~/.cache/uv` with `PYTHONPATH`.

Explicit reviews state scope beyond pending changes and distinguish source inspection from missing
runtime/browser coverage.

## Worktrees

Give a recursive `rm` its target as a literal absolute path, not a variable, glob, or relative path,
so the command shows exactly what it deletes.

Avoid bloating $TMPDIR, dependencies and build artifacts can exhaust memory-backed storage.

Before removing a worktree or branch, use `git cherry` to check whether its patches are upstream;
merge ancestry misses cherry-picked or rebased work.
