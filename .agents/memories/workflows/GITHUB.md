# GitHub

## Git

For deployment hotfixes, verify the release base before branching.
Don't assume local HEAD or the last push is what's deployed.

- Fold fixes and follow-ups into the matching unpublished commit, even
  another agent's. Drop failed attempts and their reverts from unpublished
  history. Keep distinct changes separate. Check local remote-tracking refs
  and reflog for publication; fetch only if ambiguous.
- Use Conventional Commits (`type(scope): summary`, imperative, lowercase,
  no trailing period, <=72 chars; project conventions win). Breaking changes
  need `!` and `BREAKING CHANGE:`. Add a body only if the subject doesn't
  explain why. Cover why and what, wrap at 72 columns, omit private links
  and labels.
- Before removing a worktree or branch, verify upstream patches with
  `git cherry` (ancestry misses rebases and cherry-picks). Check live
  sessions and unique edits, then always delete the exact merged source
  branch locally and remotely and clean up its worktree.

## Monitoring

Use `gh-pr-watch` (on `PATH`) to watch PR checks and review findings in a single
blocking call rather than polling `gh` across LLM turns. It polls CI check
rollup, GraphQL `reviewThreads`, reviews, and PR comments locally, saves failed
GitHub Actions logs under `$SESSION_TMP/gh-pr-watch/`, and exits on:

- `0`: `all_clear` (checks passed and post-check settle window elapsed with no
  new or unanswered findings)
- `2`: `check_failed`
- `3`: `finding` (new or unanswered review thread, review, or PR comment)
- `4`: `check_failed_and_finding`
- `5`: `pr_state_changed` (merged, closed, or head SHA changed)
- `124`: `timeout`

Pass `--sha <head>` after a push to guard against stale commits, and `--since <ISO>`
when catching comments posted right before the watch started.

When monitoring runs while main has other work or the harness caps foreground
command waits, main delegates `gh-pr-watch` to one low-cost agent using the
lookup budget and blocks on that agent without yielding the turn or polling for
updates. The monitor runs `gh-pr-watch` directly rather than writing its own
poll loop, and reports only a failed check, a new finding that needs a response,
a PR state change, or an all-clear for the watched revision. Main handles fixes
and replies and reuses the monitor if another watch is needed.

## Pull request clearance

When asked for a new PR or to clear/address feedback on an existing PR, ask
whether the user wants `FULL` or `HALF` unless already specified for that PR.
Both mean babysit the PR until checks are green and every review finding is
handled, fixing CI failures along the way. `FULL` then merges; `HALF` stops
before merge for review.

Inspect all findings from human and automated reviewers. Use GraphQL
`reviewThreads` for inline threads (`gh pr view --comments` omits them) as well
as top-level review/PR comments. Re-check after pushes and after checks settle
so late automated findings are not missed. A finding without a direct reply
leaves the PR uncleared, because the thread is the only record of how it was
handled. Do not collapse findings into a single PR-level summary comment.

- Worth fixing: fix in a commit on the PR branch, push, then reply on that
  thread (`addPullRequestReviewThreadReply` or
  `repos/{o}/{r}/pulls/{n}/comments/{id}/replies`) explaining the fix and citing
  the commit. Leave the thread unresolved for reviewer verification (unless the
  user asks to resolve it).
- Otherwise: reply on that thread with the concrete reason no change is needed,
  then resolve it (`resolveReviewThread`). Where GitHub offers no resolvable
  thread, the reply alone suffices.

## Pull request publication

Choose the landing strategy before publishing. Follow the user's or
repository's specified strategy; otherwise squash-land PRs assembled from
temporary review or integration branches. Publish each PR's intended change
once, preserving author attribution and dependency order. When
squash-merging, pass an explicit `--subject` and `--body` (or `--body-file`)
summarizing the combined changes and omitting superseded intermediate fix
commits, rather than accepting GitHub's default commit-list concatenation.

Apply review corrections to the original PR lineage rather than merging a
rebased review copy back into it. Keep temporary integration merges and
duplicate original/rebased commits out of published history. An ancestry-only
`ours` merge to make a rewritten branch fast-forwardable does not satisfy this
requirement.

Before pushing or merging, inspect the proposed commit graph and per-PR diff
against the actual upstream base. Verify both the intended final tree and the
history that will become public; equal trees and passing tests do not
establish clean history. Apply this check to supporting repositories too. For
stacked PRs, land parents first and update children so parent changes are not
published again as new changes.

## GitHub text

Drafting GitHub text leaves it unpublished and Git unchanged.
