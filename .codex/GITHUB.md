# GitHub

Read when preparing GitHub text or opening, clearing, publishing, or merging
pull requests.

## Pull request clearance

When I ask for a new PR or to clear an existing PR, ask whether I want FULL or
HALF unless I already specified it for that PR. Both mean babysit the PR until
every review finding is handled and the checks are green, fixing CI failures
along the way. FULL then means merge. HALF stops before merge so I can review.

Handle every finding from human and automated reviewers, including findings that
arrive while babysitting. A finding left without a reply leaves the PR
uncleared, because the thread is the only record of how it was handled.

- Worth fixing: fix it in a commit on the PR branch, push, then reply on the
  finding with how it was fixed, citing the commit.
- Otherwise: reply with the concrete reason it needs no change, then mark the
  thread resolved. Where GitHub offers no resolvable thread, the reply alone
  suffices.

## Pull request publication

Choose the landing strategy before publishing. Follow the user's or repository's specified
strategy; otherwise squash-land PRs assembled from temporary review or integration branches.
Publish each PR's intended change once, preserving author attribution and dependency order.

Apply review corrections to the original PR lineage rather than merging a rebased review copy
back into it. Keep temporary integration merges and duplicate original/rebased commits out of
published history. An ancestry-only `ours` merge to make a rewritten branch fast-forwardable
does not satisfy this requirement.

Before pushing or merging, inspect the proposed commit graph and per-PR diff against the actual
upstream base. Verify both the intended final tree and the history that will become public;
equal trees and passing tests do not establish clean history. Apply this check to supporting
repositories too. For stacked PRs, land parents first and update children so parent changes
are not published again as new changes.

## GitHub text

Preparing text does not authorize publishing it or changing Git state; preserve the requested
operation and approval boundary.
