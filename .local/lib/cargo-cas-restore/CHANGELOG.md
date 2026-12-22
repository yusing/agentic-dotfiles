# Changelog

## 0.5.1

- Increase default `CARGO_CAS_MAX_SIZE` retention cap from 20 GiB to 40 GiB so
  hourly GC retains more cold cross-worktree entries alongside pinned targets.
- Increase `stat-cache.v1` capacity from 16,384 to 131,072 slots (9.00 MiB max)
  to reduce direct-mapped hash collisions across multi-worktree builds.

## 0.5.0

- Expand `cargo-cas-restore stats` into an `sccache --show-stats`-style
  diagnostic report with `--detail`, `--zero`, and `--json`, plus top-level
  `--show-stats` and `--zero-stats` aliases.
- Persist invocation, materialization, miss-cause, publish, passthrough,
  stat-hash cache, timing, mold thread-limiting, and GC counters in
  `$CARGO_CAS_DIR/stats.v1` and record per-manifest `compile_ms` for measured
  compile time saved.
- Report store utilization vs. `CARGO_CAS_MAX_SIZE`, deduplication ratio,
  live/cold/reclaimable/grace-window object breakdown, corrupt manifests,
  `stat-cache.v1` slot occupancy, reflink status, cached toolchains, and top
  crates by physical footprint (`--detail`).

## 0.4.1

- Limit mold to four threads at compiler launch so Cargo fingerprints
  and cache keys stay stable.

## 0.4.0

- Skip publishing linked test executables larger than 128 MiB.

## 0.3.0

- Cache unsupported Linux `FICLONE` per `(src_dev, dst_dev)` pair to skip repeated failed ioctls on non-reflink filesystems.
- Add lock-free `(dev, ino, size, mtime) -> sha256` stat-hash cache (`$CARGO_CAS_DIR/stat-cache.v1`) for `--extern`, `.d`, and `OUT_DIR` inputs.
- Skip leftover `OUT_DIR/*.rmeta` build-script probe artifacts when hashing keys so crates like `eyre` hit across worktrees.
- Add native `launch` subcommand (`cargo-cas-launch`) that replaces shell/Node launcher overhead and auto-enables `ccache` for C/C++ `build.rs` builds when installed.

## 0.2.0

- Add `CARGO_CAS_ALLOW_INCREMENTAL=1` (`1` | `true` | `cache`) so `-C incremental=...` builds check CAS before running `rustc`, sharing action keys with non-incremental builds while preserving local incremental state on cache misses.

## 0.1.0

Initial production release of `cargo-cas-restore`:
- Exact-key before-build CAS restoration for `rustc` invocations (rlibs, proc-macros, binaries, test harnesses, dylibs, dep-info `.d`, `build.rs` / `OUT_DIR` inputs).
- Automatic reflink (`FICLONE` / `clonefile`), hardlink, and fresh-mtime copy fallback for `ext4` and clone-capable filesystems without cross-target Cargo freshness regressions.
- Concurrent-writer-safe `gc` subcommand with short-phase `flock` locking, grace window, and configurable size/LRU retention.
