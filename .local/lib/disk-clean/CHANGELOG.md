# Changelog

## cargo-worktree 2.0.0

Remove worktree dependency seeding (`seedProfile`, `seedPaths`) now that
`cargo-cas-restore` handles cross-worktree artifact reuse. Retain only
`.cargo-worktree-owner` tracking and fd 9 `flock` pinning.

## cargo-worktree 1.2.0

Skip worktree dependency seeding when `cargo-cas-restore` is active (via
`RUSTC_WRAPPER` or Cargo config `rustc-wrapper`, unless `CARGO_CAS_DISABLE=1`),
avoiding redundant `.rlib`/`.fingerprint` copies that CAS already restores.

## 1.10.0

Sweep superseded Cargo artifact hashes (`sweepStaleCargoArtifacts`) in active
managed and in-tree targets on Linux before running `cargo-cas-restore gc`:
retains the newest fingerprint hash per `(crate, unit)` and any hash used
within 24 hours, removing older duplicate `.rlib`/`.rmeta`/binary/build-script
groups while holding all profile Cargo locks so stale CAS hardlinks can also be
reclaimed.

## 1.9.0

Clear pacman's package cache (`pacman -Scc` with affirmative stdin
confirmation, avoiding `--noconfirm`'s `[y/N]` default of No) on Linux when
`pacman` is on `PATH`, using `/etc/agentic-dotfiles-setup-root` when present
(or `sudo` as fallback) and previewing the command without mutating in
`--dry-run` mode.

## 1.8.0

Run `brew cleanup --prune=all` (or `brew cleanup --prune=all --dry-run` in
dry-run mode) with `HOMEBREW_NO_AUTO_UPDATE=1` and `HOMEBREW_NO_ENV_HINTS=1`
when `brew` is on `PATH`, reclaiming outdated Homebrew versions and cached
downloads without triggering auto-updates.

## 1.7.0

Run `cargo-cas-restore gc` (or `cargo-cas-restore gc --dry-run` in dry-run mode)
after orphan/dead Rust target removal when `~/.cache/rust/cas` (or `CARGO_CAS_DIR`)
and `cargo-cas-restore` are present, reclaiming unreferenced or over-budget CAS
entries while sparing active builds and readers.

## cargo-worktree 1.1.0

Keep format and metadata targets empty. Lazily seed only the requested build
profile and target, without overwriting existing Cargo outputs.

## 1.6.0

Clear Bun's package cache (`bun pm cache rm`) during cleanup and preview the
step in `--dry-run` without mutating the cache.

## 1.5.1

Keep the four most recently used incremental caches per crate instead of two, so
a crate's build, check, test build and test check each keep theirs and a mode
used less than daily does not recompile from scratch.

## 1.5.0

Remove stale Rust incremental caches from active targets: per crate, keep the two
most recently used `incremental/<crate>-<id>/` directories and any used within a
day, and remove older ones only while holding the profile's Cargo locks. Busy
profiles, fresh, symlinked, foreign-owned and mounted entries are retained.

## cargo-worktree 1.0.3

Skip stale duplicate third-party fingerprint hashes older than 24 hours relative
to each crate's newest build when seeding a linked worktree target directory.

## 1.4.0

Skip a Docker host whose daemon is unreachable, whatever the CLI's error wording,
instead of failing the run. Prune unused images and build cache on running Colima
Docker profiles through their own sockets, cleaning a shared daemon once. On macOS,
prune images unused by Apple `container` containers.

## 1.3.0

Prune unused Docker images (`docker image prune -a --force`) and build cache
(`docker builder prune --force`) while preserving containers and volumes, and
preview reclaimable Docker space in `--dry-run` via `docker system df`.
Identify and remove dead untagged managed Rust targets under `~/.cache/rust/targets`
whose `.d` dep-info proves an exact missing `Cargo.toml` hash and whose files are
idle and unlocked. Sweep idle unlocked in-tree Cargo `target/` directories across
`~/projects` and `/workspace` (also scanning `/workspace` for abandoned Rust
working sessions). Clean stale unreferenced `~/.cache/mekugi-*` test scratch
directories.

## 1.2.2 / cargo-worktree 1.0.2

Build both helpers with scriptc. Acquire Cargo cache locks through the
link-time flock binding while retaining the open file descriptor.

## 1.2.1

Detect pre-created Cargo targets lacking `CACHEDIR.TAG` via `.rustc_info.json`
and a profile `.cargo-lock`, and scan `~/.cache/rust/targets` for abandoned
`-working` sessions. Treat linked worktree targets as orphaned when their
checkout's `.git` marker is gone even if untracked leftovers remain. Sweep
legacy `run-build-script-*` fingerprints whose `invoked.timestamp` sits under
`build/<entry>/`.

## cargo-worktree 1.0.1

Resolve the primary source checkout when Git stores its directory separately,
and return the prepared target as a Cargo configuration argument.

## 1.2.0

Clean registered Cargo target caches after their worktree path disappears.
Add the cargo-worktree 1.0.0 launcher helper for seeding and recording these caches.

## 1.1.0

Sweep recognized artifacts in the retired shared Cargo target regardless of age,
skipping profiles with held Cargo locks.
Run temporary cleanup independently.

## 1.0.0

Replace the duplicated Fish and Zsh cleaners with one compiled helper. Preserve
active build caches and dependencies instead of purging them. Prune tool versions
unused by tracked configurations and running processes, verify npm cache contents,
and clean recognized inactive temporary fixtures. Add dry-run previews, visible
failures, and before/after available-space measurements.
Selectively remove abandoned Rust incremental working sessions under Cargo targets
in the projects directory, holding rustc-compatible exclusive locks through removal.
Retain finalized caches, locked sessions, and recently modified trees.
Reject mount intersections using Linux mount information, including same-filesystem
bind mounts, and open malformed lock candidates nonblocking before validation.
Add opt-in cleanup for an explicitly retired older Go release. Validate archive
structure and exact compiler headers while retaining current-toolchain entries,
indexes, opaque data, executables, and modules. Do not infer retirement from age.
Keep retired-Go invocations scoped to Go without repeating the standard cleanup.
