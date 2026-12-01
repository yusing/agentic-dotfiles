# Changelog

## 1.0.0

Initial version of `gh-pr-watch`, a deterministic GitHub PR watcher that polls
PR check rollup status, GraphQL `reviewThreads`, reviews, and PR comments in a
single blocking call and exits on check failure, new or unanswered findings,
PR state/head SHA changes, timeout, or post-check settle all-clear.
