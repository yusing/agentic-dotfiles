# Changelog

## 1.2.0

Remove retired `taskDirectory` and `sessionTaskFiles` helpers after cutting
task ledgers over to Central.

## 1.1.0

Add `taskDirectory` and `sessionTaskFiles` to resolve validated per-session
task-file paths under `${XDG_STATE_HOME:-$HOME/.local/state}/agent-work/` in
numeric suffix order.

## 1.0.0

Initial TypeScript release of session-id, digest, and state-path helpers.
