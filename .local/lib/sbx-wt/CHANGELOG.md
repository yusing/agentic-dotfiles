# Changelog

## 2.0.2

Switching sandbox names now stops the previous sandbox after a successful
sync. A stop failure warns without undoing the new binding.

## 2.0.1

Put automatic sync, remote execution, Git and local Kantei first in
`--help`. Separate manual recovery and standalone hook integration.

## 2.0.0

- Sync the real branch tip, staged tree and local files automatically.
  Return sandbox edits without staging them. Preserve tracked ignored
  files, ignored build caches and independent local edits.
- Add `sbx-wt git`. Run commit hooks in a staged sandbox checkout and
  sign once locally. Both checkouts get the exact same commit.
  Declare extra generated files or directories in `hookOutputs`.
- Sync before `sbx-wt kantei`, then review locally with host credentials.
- Add `sbx-wt recipes` and named Make, Just and Shadowtree recipes with
  output files and an optional local target. Unbound recipes lease a
  sandbox automatically.

## 1.1.0

Simplify `sbx-wt exec` so single-argument shell commands run directly inside the
login shell without `--` or `bash -lc` wrapping while preserving multi-argument
argv execution. Delay ephemeral `sbx-wt down` deletion by 5 minutes by default
so follow-up commands reuse the warm sandbox, cancelling the timer on reuse and
supporting `sbx-wt down --now` for immediate removal.

## 1.0.0

Initial scriptc-compiled worktree helper for Docker Cloud Sandboxes.
Adds Git-native incremental snapshot sync, login-shell command execution,
isolated remote pre-commit delegation, advisory flock serialization around
short cloud control-plane calls, and ephemeral or KEEP lifecycle commands.
