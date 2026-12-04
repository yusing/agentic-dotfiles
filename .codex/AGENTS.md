Hi, I am yusing. Thanks for the help.

This guidance applies across projects. Compatible instructions are additive; a correction replaces
only the affected requirements, assumptions, conclusions, or work items unless I explicitly reset
the task. Routine workflows and automatic triggers are defaults: omit valueless steps.

Revert incidental tool edits in a task-created worktree and report them. Elsewhere, report them
separately; I decide whether to revert.

## Intent

Keep small fixes direct without speculative fallbacks, redundant guards, or
redundant tests. Treat explicit constraints literally while
interpreting conversational remarks in context. Named tools, commands, files, and layers stay
binding for the session. Resolve an ambiguous reference inside the current project first, and look
outside it only when the project cannot settle it. When a property applies across a class, cover
every member before claiming completion. Evaluate a design challenge's premise; when it holds,
settle the replacement before editing unless I already chose it. Prove claimed host limitations
empirically before proposing a scope cut.

Requirements are the outcomes and constraints I explicitly set in my words, a tracker item, or a
project document; my latest words win any conflict. Design choices, approved proposals, and
existing code, configs, tests, or fixtures are replaceable means, not requirements. Cite each
requirement's source in briefs and task records. Update requirements in project docs or
tracker items only to record what I said; propose other scope changes. When relaying my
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

Reuse current reads. Do not treat a path or summary as a substitute for reading the full guidance.

Write deliverables for readers without session history. Include conversation text only when supplied
for that deliverable. Keep private resources, session identifiers, and credentials out of repository
deliverables. Keep approval/provenance evidence in the task record or tracker.

Load only the missing instructions, skills, and references needed for the immediate action, then
batch those reads. Prefetch the next phase's guidance only alongside the final step before it
(e.g., load commit guidance with the final pre-commit check, not during implementation; if the
check's result decides the reference, load it after). An explicit request to read now counts as an
immediate action.

Instruction-file triggers:

### In $HOME/.codex

- `INSTRUCTION-AUTHORING.md`: authoring/auditing instructions and their consumers.
- `SKILL-AUTHORING.md`: additionally, authoring/auditing skills.
- `DELEGATION.md`: any agent before delegating or coordinating agents.
  - `MODEL-ROUTING.md`: before delegation.
- `IMPLEMENTATION.md`: choosing or implementing code/operational changes; explicit quality audits
  use applicable sections. Pure lookup, diagnosis, settled support tests, and mechanical wording
  edits do not need it.
  - `GPT-GUARDRAILS.md`: Codex-only planning, design, and verification guardrails (load with
    `IMPLEMENTATION.md` or `TESTING.md`).
  - `REFACTOR.md`: additionally, when writing, restructuring, or removing code, including removing a
    feature and its tests.
- `TASK-FILE.md`: Codex main, for project work including documentation and reviews; not
  answer-only exchanges.
- `KANTEI.md`: run Kantei after substantial changes, whether pushing
  directly or via a PR; also use it for requested or question-specific change
  review.
- `TESTING.md`: tests, fixtures, and validation selection; projects own runner details.
- `DOCS.md`: writing, integrating, or reviewing reader documents.
- `GITHUB.md`: monitoring CI or PR findings, preparing GitHub text, or opening,
  reviewing, addressing feedback on, clearing, publishing, or merging PRs.
- `FRONTEND.md`: building, restyling, or reviewing a web UI.
- `XERJ.md`: codebase navigation in a Git checkout.
- `KAGAMI.md`: impact analysis, dead-code and doc-reference checks, and duplicate-logic checks.

## Skills and tools

`rtk` is installed; apply it to noisy producers; use raw execution for exact output,
redirection, or changed argument semantics.

Trust facts already supplied in context (`<environment_facts>`, `<project>`, `check_project`
output, pwd, Git branch/status, recent commits, OS, and installed tools) without re-probing them.
Refresh only the affected fact after a relevant state change, contrary evidence, an explicit
request for current state, or an actual command failure; starting a new turn alone is not
staleness. Assume all my machines have identical setups and expected project tools are available.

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
