---
name: commit
description: Rewrite, fold, or split git commit history and write structured commit bodies (feat, fix, perf, refactor, test). Load when rebasing, folding fixes into earlier commits, splitting mixed or generated changes, or writing multi-paragraph commit messages.
disable-model-invocation: false
---
# Commit

Standing red lines (Conventional Commits <=72 chars, GPG signing, folding local fixes even from
another agent/session, separating generated code from handwritten edits in commits/squashes/merges,
and push/rewrite authorization) live in `CORE.md`.

## History and rewrite mechanics

- Keep each commit one coherent, independently valid change; split unrelated changes and separate
  enabling refactors from behavior changes.
- Commit at user-named boundaries; keep intermediate steps uncommitted and drop failed attempts
  with their reverts from unpublished history.
- Fold pending `fixup!`/`amend!` markers and local corrections into unpublished targets before
  completion; keep distinct changes (such as pre-existing published bugs) separate.
- A commit is published if any remote branch contains it, not just the tracked upstream. Before
  rewriting, fetch and run `git branch -r --contains <oldest rewritten commit>`; start above the
  newest published commit unless the user authorizes rewriting it.
- If a commit-msg hook rejects `fixup!`/`amend!`, commit with the final message and fold via a
  scripted rebase todo line `fixup -C <correction>` placed after the target.
- At a rebase `edit` stop, commit staged changes yourself before `git rebase --continue` so the
  pre-commit hook runs.
- Exclude unrelated working-tree/staged changes; ask before tracking pre-existing untracked files.
- Reuse current inspection and validation; do not run a routine status/diff/log checklist.
- Report signing failures as blockers instead of bypassing signing.
- Tags, new remote branches, force pushes, and diverged/non-default branches require explicit
  approval; preserve local-only restrictions and do not carry approval across tasks.

## Message format

Documented project conventions take precedence.

- Valid types (choose by effect, not files touched): `feat`, `fix`, `perf`, `refactor`, `docs`,
  `test`, `build`, `ci`, `chore`, `revert`. Optional lowercase scope; breaking changes use `!`
  plus a `BREAKING CHANGE:` trailer.
- Subject: imperative, lowercase start, no trailing period, <=72 chars including prefix and work
  reference. Name the concrete effect, not vague verbs like "align" or "update" alone.
- Append the task's work reference only when supplied or established for this change; never borrow
  one from an unrelated recent commit.
- Trailers (`Fixes #123`, `Refs #123`, `Link: <url>`, `Co-authored-by:`) go on separate lines after
  a blank line; keep private resource links out of public commit messages.

### Body and references

- Omit the body when the subject explains why the commit exists. Otherwise write 3-12 lines wrapped
  at 72 columns (URLs/trailers may run longer) explaining why and what changed, using supported
  evidence and distinguishing observed results from expectations (do not run extra checks just for
  the message). State facts from private/temporary sources without their labels or links.
- For squashes, derive the message from combined changes and drop superseded intermediate steps.
- Read the matching reference for `feat`, `fix`, `perf`, `refactor`, or `test` bodies:
  [feat](references/feat.md), [fix](references/fix.md), [perf](references/perf.md),
  [refactor](references/refactor.md), [test](references/test.md).
- `docs`: what readers lacked or had wrong, and what the doc now gives them. `chore`/`build`/`ci`:
  usually subject only unless non-obvious. `revert`: keep `This reverts commit <sha>.` and state
  why it was withdrawn.
