# Changelog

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
