# cargo-cas-restore

Zero-dependency Rust `RUSTC_WRAPPER` that performs before-build exact-key content-addressed restoration for Cargo workspaces, including proc-macros, `build.rs` / `OUT_DIR` generated files, binaries, tests, and dynamic libraries.

## How it works

1. Computes a deterministic SHA-256 key from the `rustc` identity, normalized flags, crate source and dep-info closure, `OUT_DIR` contents, `--extern` / `-L` inputs, and tracked environment variables.
2. On a cache hit, materializes outputs from `$CARGO_CAS_DIR/objects` into the Cargo target directory before invoking `rustc`:
   - On clone-capable filesystems (XFS, Btrfs, APFS), uses `FICLONE` / `clonefile` reflinks.
   - On `ext4` and other non-reflink filesystems, uses hardlinks when the cached object `mtime` is already newer than all `OUT_DIR` / `--extern` inputs, and falls back to a fresh-mtime copy when an older hardlink would invalidate Cargo freshness checks in another target.
3. On a cache miss, runs `rustc`, records outputs into the CAS atomically, and writes a manifest under `$CARGO_CAS_DIR/manifests`.
4. Non-cacheable invocations (`-vV`, `--print`, stdin `-`, and `-C incremental=...` unless `CARGO_CAS_ALLOW_INCREMENTAL=1`) pass directly through to `rustc`.

## Subcommands

- `cargo-cas-restore --version`: prints the version.
- `cargo-cas-restore gc [--dry-run] [--max-size 20G] [--grace-secs 3600] [--purge-unreferenced]`: garbage-collects unreferenced or LRU-evicted CAS entries using short-phase `flock` locking so active builds and readers are spared.
- `cargo-cas-restore stats`: prints manifest/object counts and physical disk usage.

## Environment variables

- `CARGO_CAS_DIR`: CAS root directory (default: `$XDG_CACHE_HOME/rust/cas` or `~/.cache/rust/cas`).
- `CARGO_CAS_MAX_SIZE`: target retention cap for `gc` (default: `20G`).
- `CARGO_CAS_GRACE_SECS`: grace window in seconds before unreferenced CAS objects are eligible for eviction (default: `3600`).
- `CARGO_CAS_MATERIALIZE`: materialization mode (`auto` | `reflink` | `hardlink` | `copy`; default: `auto`).
- `CARGO_CAS_ALLOW_INCREMENTAL=1`: allows `-C incremental=...` invocations (`1` | `true` | `cache`) to check CAS before invoking `rustc`, stripping `-C incremental=...` and `CARGO_INCREMENTAL` from the action key while preserving local incremental compilation on cache misses.
- `CARGO_CAS_DISABLE=1`: bypasses the cache and executes `rustc` directly.
- `CARGO_CAS_NO_CCACHE=1`: disables automatic `ccache` wiring in `cargo-cas-launch`.
- `CARGO_CAS_LOG`: optional path to append JSONL hit/miss/passthrough telemetry.
