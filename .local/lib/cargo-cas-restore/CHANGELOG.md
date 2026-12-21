# Changelog

## 0.2.0

- Add `CARGO_CAS_ALLOW_INCREMENTAL=1` (`1` | `true` | `cache`) so `-C incremental=...` builds check CAS before running `rustc`, sharing action keys with non-incremental builds while preserving local incremental state on cache misses.

## 0.1.0

Initial production release of `cargo-cas-restore`:
- Exact-key before-build CAS restoration for `rustc` invocations (rlibs, proc-macros, binaries, test harnesses, dylibs, dep-info `.d`, `build.rs` / `OUT_DIR` inputs).
- Automatic reflink (`FICLONE` / `clonefile`), hardlink, and fresh-mtime copy fallback for `ext4` and clone-capable filesystems without cross-target Cargo freshness regressions.
- Concurrent-writer-safe `gc` subcommand with short-phase `flock` locking, grace window, and configurable size/LRU retention.
