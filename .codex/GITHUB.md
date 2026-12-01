# GitHub

## Monitoring

When CI checks or PR review findings need ongoing monitoring, main delegates
the watch to one low-cost agent using the lookup budget. Main blocks on that
agent without yielding the turn or polling for updates. The monitor reports a
failed check, a new finding that needs a response, or an all-clear for the
watched revision. An unchanged pending state needs no update. Main handles
fixes and replies and reuses the monitor if another watch is needed.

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
once, preserving author attribution and dependency order.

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

Preparing text does not authorize publishing it or changing Git state; preserve
the requested operation and approval boundary.
