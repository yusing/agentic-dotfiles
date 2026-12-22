# cargo-cas-restore

Zero-dependency Rust `RUSTC_WRAPPER` that performs before-build exact-key content-addressed restoration for Cargo workspaces, including proc-macros, `build.rs` / `OUT_DIR` generated files, binaries, tests, and dynamic libraries.

## How it works

1. Computes a deterministic SHA-256 key from the `rustc` identity, normalized flags, crate source and dep-info closure, `OUT_DIR` contents, `--extern` / `-L` inputs, and tracked environment variables.
2. On a cache hit, materializes outputs from `$CARGO_CAS_DIR/objects` into the Cargo target directory before invoking `rustc`:
   - On clone-capable filesystems (XFS, Btrfs, APFS), uses `FICLONE` / `clonefile` reflinks.
   - On `ext4` and other non-reflink filesystems, uses hardlinks when the cached object `mtime` is already newer than all `OUT_DIR` / `--extern` inputs, and falls back to a fresh-mtime copy when an older hardlink would invalidate Cargo freshness checks in another target.
3. On a miss, runs `rustc` and publishes the outputs and manifest.
   If a `--test` executable exceeds 128 MiB, the wrapper skips publishing
   that invocation. Existing entries can still be restored.
4. When rustc selects mold with `-C link-arg=-fuse-ld=mold`, the wrapper
   limits mold to four threads at launch. Explicit thread flags win.
   Keep this scheduling default out of Cargo rustflags to preserve reuse.
5. Non-cacheable invocations (`-vV`, `--print`, stdin `-`, and `-C incremental=...` unless `CARGO_CAS_ALLOW_INCREMENTAL=1`) pass directly through to `rustc`.

## Subcommands

- `cargo-cas-restore --version`: prints the version.
- `cargo-cas-restore gc [--dry-run] [--max-size 20G] [--grace-secs 3600] [--purge-unreferenced]`: garbage-collects unreferenced or LRU-evicted CAS entries using short-phase `flock` locking so active builds and readers are spared.
- `cargo-cas-restore stats [--detail] [--zero] [--json]` (aliases: `--show-stats`, `--zero-stats`): prints an `sccache`-style summary of invocation hit/miss/passthrough counters, materialization modes, miss causes, timing and compile time saved, `stat-cache.v1` hit rate and occupancy, GC status, cache cap utilization, deduplication, and (`--detail`) top crates by physical CAS footprint.

## Environment variables

- `CARGO_CAS_DIR`: CAS root directory (default: `$XDG_CACHE_HOME/rust/cas` or `~/.cache/rust/cas`).
- `CARGO_CAS_MAX_SIZE`: target retention cap for `gc` (default: `20G`).
  On Linux, setup enables `cargo-cas-gc.timer` to trim `~/.cache/rust/cas`
  hourly. Live hardlinks and the grace period can keep usage above the cap.
- `CARGO_CAS_GRACE_SECS`: grace window in seconds before unreferenced CAS objects are eligible for eviction (default: `3600`).
- `CARGO_CAS_MATERIALIZE`: materialization mode (`auto` | `reflink` | `hardlink` | `copy`; default: `auto`).
- `CARGO_CAS_ALLOW_INCREMENTAL=1`: allows `-C incremental=...` invocations (`1` | `true` | `cache`) to check CAS before invoking `rustc`, stripping `-C incremental=...` and `CARGO_INCREMENTAL` from the action key while preserving local incremental compilation on cache misses.
- `CARGO_CAS_DISABLE=1`: bypasses the cache and executes `rustc` directly.
- `CARGO_CAS_NO_CCACHE=1`: disables automatic `ccache` wiring in `cargo-cas-launch`.
- `CARGO_CAS_LOG`: optional path to append JSONL hit/miss/passthrough telemetry.
