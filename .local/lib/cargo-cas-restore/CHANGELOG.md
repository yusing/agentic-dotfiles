# Changelog

## 0.1.0

Initial production release of `cargo-cas-restore`:
- Exact-key before-build CAS restoration for `rustc` invocations (rlibs, proc-macros, binaries, test harnesses, dylibs, dep-info `.d`, `build.rs` / `OUT_DIR` inputs).
- Automatic reflink (`FICLONE` / `clonefile`), hardlink, and fresh-mtime copy fallback for `ext4` and clone-capable filesystems without cross-target Cargo freshness regressions.
- Concurrent-writer-safe `gc` subcommand with short-phase `flock` locking, grace window, and configurable size/LRU retention.
