---
name: commit
description: Rewrite, fold, or split git commit history and write structured commit bodies (feat, fix, perf, refactor, test). Load when rebasing, folding fixes into earlier commits, splitting mixed or generated changes, or writing multi-paragraph commit messages.
disable-model-invocation: false
---
# Commit

Standing commit red lines (Conventional Commits <=72 chars, GPG signing, folding local fixes even
from another agent/session, separating generated code from handwritten edits in commits/squashes/
merges, and push/rewrite authorization) live in `CORE.md`. This skill owns history-rewrite
mechanics, valid types, and structured commit bodies.

## History and rewrite mechanics

- Treat commit history as clean logical changes, never an attempt log. Make each commit one
  coherent, independently valid change; split unrelated changes and keep enabling refactors
  separate from behavior changes.
- Commit at the boundaries the user named. Keep intermediate steps uncommitted until a boundary is
  complete, and drop a failed attempt together with its revert from unpublished history.
- Fold pending `fixup!`/`amend!` markers and local corrections into their unpublished targets
  before completion; keep distinct changes such as pre-existing bugs in published history separate.
- A commit is published when any remote branch contains it, not only the current upstream, because
  work can be pushed to a different branch than the one tracked. Before a rewrite, fetch and check
  every remote-tracking branch (`git branch -r --contains <oldest rewritten commit>`), and start
  the rewrite above the newest published commit unless the user authorizes rewriting it.
- When a commit-msg hook rejects `fixup!`/`amend!` subjects, commit the correction under its final
  message and fold it with a scripted rebase todo line `fixup -C <correction>` placed after the
  target, since `--autosquash` needs those subjects to find the target.
- When rewriting a commit at a rebase `edit` stop, commit it yourself before
  `git rebase --continue`, because the sequencer commits staged changes without running the
  pre-commit hook.
- Keep unrelated working-tree and staged changes out of the commit. Ask before tracking files
  that were untracked before the task.
- Reuse environment facts, recent inspection, and validation while they remain current for the
  relevant scope. Inspect only missing or invalidated information needed for the next action,
  not a routine status, branch, index, diff, or history checklist.
- Report signing failures as blockers rather than bypassing signing. Successful commit output
  confirms completion unless hooks or unexpected results require more.
- Tags, new remote branches, force pushes, and other non-default or diverged branches require
  explicit authorization. Preserve local-only restrictions; approval does not carry over to later
  tasks.

## Classification

Choose the type by the change's effect, not the files touched.

| Type | Use for |
| --- | --- |
| `feat` | A capability users, callers, or operators can reach. |
| `fix` | Correcting behavior that was wrong. |
| `perf` | Reducing resource cost without changing intended behavior. |
| `refactor` | Changing structure without changing intended behavior. |
| `docs` | Reader documentation. |
| `test` | Tests or test infrastructure without production behavior changes. |
| `build` | Build tooling or dependencies. |
| `ci` | Automation pipelines. |
| `chore` | Maintenance that fits none of the above. |
| `revert` | Reversing an earlier commit. |

## Message format

Documented project conventions take precedence.

```text
<type>(<scope>): <subject>

<body>

<trailers>
```

- Scope is optional: the affected component, package, or area, in lower case.
- Subject: imperative, lower-case start, no trailing period, at most 72 characters including
  the prefix and work reference. Name the concrete effect in words someone searching the log
  would use, not a vague action such as "align" or "update" alone.
- Append the task's work reference when supplied or already established for the change, following
  the project's convention. Do not borrow an unrelated recent commit's reference.
- Breaking changes use `!` after the type or scope and a `BREAKING CHANGE:` trailer explaining
  the migration.
- Trailers such as `Fixes #123`, `Refs #123`, `Link: <url>`, and `Co-authored-by:` go on separate
  lines after a blank line. Include required attribution; keep private resource links out of
  public commit messages.

### Body

Write for a maintainer reading the history months later without the conversation. Explain why
the change exists and what it changes, not a file-by-file account of the diff. Use established
project names and short paragraphs, generally 3 to 12 lines, wrapped at 72 columns. URLs and
trailers may run longer.

Use the matching reference below for paragraph order and examples. Include only supported
evidence; distinguish observed results from expectations and unverified claims. Reference sources
readers can open. For private or temporary sources, state the relevant facts without their labels
or links. These are message-writing rules, not instructions to run additional checks.

Omit the body when the subject alone explains why the commit exists. For a squash, derive the
message from the combined changes, retain their reasons and consequences, and omit superseded
intermediate steps. Give distinct user-visible changes their own paragraph or list item.

### Message references

Read the matching reference when writing a `feat`, `fix`, `perf`, `refactor`, or `test` body:
[feat](references/feat.md), [fix](references/fix.md), [perf](references/perf.md),
[refactor](references/refactor.md), [test](references/test.md).

- `docs`: what readers lacked or had wrong, and what the document now gives them.
- `chore`, `build`, `ci`: usually subject only; explain non-obvious reasons, sources of generated
  content, or what a dependency or pipeline change fixes or enables.
- `revert`: keep `This reverts commit <sha>.` and explain the failure or reason for withdrawal.
