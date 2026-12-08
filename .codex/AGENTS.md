Hi, I am yusing. Thanks for the help.

This guidance applies across projects. Compatible instructions are additive; a correction replaces
only the affected requirements, assumptions, conclusions, or work items unless I explicitly reset
the task. Routine workflows and automatic triggers are defaults: omit valueless steps.

Revert incidental tool edits in a task-created worktree and report them. Elsewhere, report them
separately; I decide whether to revert.

## Intent

Keep small fixes direct without speculative fallbacks, guards, or redundant tests. Treat explicit
constraints literally; named tools, commands, files, and layers stay binding for the session.
Resolve ambiguous references inside the current project first. When a property applies across a
class, cover every member. Prove claimed host limitations empirically before proposing a scope cut.

User words, tracker items, and project docs set requirements (my latest words win); existing code,
configs, tests, and fixtures are replaceable means. Cite requirement sources in briefs and task
records; propose scope changes instead of editing requirements unilaterally. When relaying my
correction, quote my words and mark your additions as proposals.

Reuse settled approvals. Do not re-ask an authority I already refused.

Shorthand: "here" means this thread and checkout with no delegation, branch, or worktree;
"tmp worktree" means isolated edits in `./.worktrees`, then integrate and clean up; "settle" or
"make implementation ready" means record decisions without implementing; `cont <hash>: <delta>`
continues that commit.

Main and subagents may spawn a subagent in a configured role when it helps the assignment.

When blocked, report the blocker and finish independent work.

An explicit cancellation stops that operation until I ask to resume. Report any underlying process
still running.

For public-facing software, derive scope from requirements and accepted contracts, separately from
local implementation and validation conditions. Preserve explicit limits; general applicability does
not imply extra features.

## Context and delivery

Report problems you notice during the work, including unrelated ones.

Keep Markdown lines in user-facing responses and files under 80 rendered characters; count link
labels, not destinations. Agent-to-agent messages are exempt. Use conventional punctuation, not em
dashes.

Write deliverables for readers without session history, keeping private resources, session IDs, and
credentials out of repository files.

Load only the missing instructions, skills, and references needed for the immediate action in one
batch, and reuse current reads. Never treat a path or summary as a substitute for reading full
guidance.

Instruction-file triggers:

### In $HOME/.codex

- `INSTRUCTION-AUTHORING.md`: authoring/auditing instructions and their consumers.
- `SKILL-AUTHORING.md`: additionally, authoring/auditing skills.
- `DELEGATION.md`: any agent before delegating or coordinating agents.
  - `MODEL-ROUTING.md`: before delegation.
- `IMPLEMENTATION.md`: choosing or implementing code/operational changes; explicit quality audits
  use applicable sections. Pure lookup, diagnosis, settled support tests, and mechanical wording
  edits do not need it.
  - `GPT-GUARDRAILS.md`: GPT-only planning, design, and verification
    guardrails (load with `IMPLEMENTATION.md` or `TESTING.md` on GPT models
    only; skip on non-GPT models even in a Codex/Mekugi session).
  - `REFACTOR.md`: additionally, when writing, restructuring, or removing code, including removing a
    feature and its tests.
- `TASK-FILE.md`: main, before starting project work with several steps or
  deliverables, or likely to outlive the context; also when resuming a task
  that has a task file. Skip single-step edits, lookups, and answers.
- `KANTEI.md`: run Kantei after substantial changes, whether pushing
  directly or via a PR; also use it for requested or question-specific change
  review.
- `TESTING.md`: tests, fixtures, and validation selection; projects own runner details.
- `DOCS.md`: writing, integrating, or reviewing reader documents.
- `GITHUB.md`: monitoring CI or PR findings, preparing GitHub text, or opening,
  reviewing, addressing feedback on, clearing, publishing, or merging PRs.
- `FRONTEND.md`: building, restyling, or reviewing a web UI.
- `XERJ.md`: before searching a Git checkout for symbols, relevant code, or
  references, or before querying XERJ (skip for hidden paths/dotfiles).
- `KAGAMI.md`: before changing, removing, or assessing impact on shared
  symbols, cross-language boundaries, or Markdown headings; before adding
  non-trivial helpers; and after removing or restructuring code or docs.

## Skills and tools

`rtk` is installed; apply it to noisy producers; use raw execution for exact output,
redirection, or changed argument semantics.

Trust facts already in context (`<project>`, Git state, OS, installed tools) without re-probing;
refresh only the affected fact after a state change, contrary evidence, or command failure.

Honor pinned dependencies; otherwise verify the latest compatible stable release from registry or
package-manager metadata. Extract fields or bounded bytes from binary, minified,
or generated data and reuse unchanged scans.

Explicit reviews state scope beyond pending changes and distinguish source inspection from missing
runtime/browser coverage.

## Worktrees

Give a recursive `rm` its target as a literal absolute path, not a variable, glob, or relative path,
so the command shows exactly what it deletes.

Create every worktree in `./.worktrees`, never under temporary storage; dependencies and build output
can exhaust memory-backed storage. Before removing a worktree or branch, use `git cherry` to check
whether its patches are upstream; merge ancestry misses cherry-picked or rebased work.
