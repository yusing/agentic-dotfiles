# disk-clean

Run `disk-clean --dry-run` to preview, then `disk-clean` to clean. Fish and Zsh use
the same compiled helper. Rebuild it with `compile-agent-tools` after source changes.

The helper runs `mise prune --tools --yes`, `npm cache verify`,
`bun pm cache rm`, `brew cleanup --prune=all` (with
`HOMEBREW_NO_AUTO_UPDATE=1` and `HOMEBREW_NO_ENV_HINTS=1`, using `--dry-run` in
preview mode when `brew` is installed), and on Linux when `pacman` is installed,
`pacman -Scc` with affirmative stdin confirmation (directly as root, via
`/etc/agentic-dotfiles-setup-root` when installed, or via `sudo` as fallback,
previewed without mutating in `--dry-run`). Mise protects
tracked configurations and running tools. Versions used only
through ad-hoc `mise exec tool@version` or environment overrides are not protected;
put required versions in a tracked Mise configuration before cleaning.

When `docker` is installed, `disk-clean` prunes unused images
(`docker image prune -a --force`) and build cache (`docker builder prune --force`) on
the default host (`DOCKER_HOST` or the current context) and on every running Colima
profile that uses the Docker runtime, addressed through the profile's own socket.
It skips hosts whose daemon is unreachable, stopped Colima profiles, and Colima
profiles with other runtimes, and cleans a daemon reached through two hosts once.
It never starts Colima. All containers and volumes stay untouched. `--dry-run`
reports each host's reclaimable image and build-cache totals via `docker system df`
without mutating Docker storage.

On macOS, when Apple's `container` CLI services are running, `disk-clean` removes
images that no container uses (`container image prune --all`). Containers, including
the stopped `buildkit` builder and its build cache, and volumes stay untouched.
`--dry-run` reports image totals via `container system df`. Stopped services are skipped.

Temporary cleanup runs separately. See [temporary cleanup](../../../README.md#temporary-cleanup).

Rust cleanup discovers Cargo target directories under `~/projects`, `/workspace`, and
`~/.cache/rust/targets` (override project roots with `DISK_CLEAN_PROJECT_ROOTS`),
including pre-created targets identified by `.rustc_info.json` plus a profile
`.cargo-lock`, worktrees, and cross-target/custom profiles. It removes idle unlocked
in-tree `target/` directories (siblings of a `Cargo.toml`, untouched for two hours),
dead untagged managed targets under `~/.cache/rust/targets` whose `.d` dep-info
cryptographically matches a missing `Cargo.toml` (untouched for two hours and
unlocked), and recognized unfinished
`-working` sessions untouched for two hours, holding the existing rustc-compatible
exclusive lock until removal finishes. Finalized caches, locked sessions, symlinks,
foreign owners, and mounted children are retained. Missing or indeterminate locks
are never treated as permission to delete.

Rust gives each feature set, flag set and checkout of a crate its own
`incremental/<crate>-<id>/` directory and never collects the ones it stops using.
For each crate, `disk-clean` keeps the four most recently used directories (one per
build, check, test build and test check) and any
used within a day, and removes the rest only while holding all of the profile's
Cargo locks, which Cargo holds for a whole build. A busy profile, or one without a
`.cargo-lock`, is skipped. A
wrongly removed directory costs one non-incremental rebuild of that crate variant.

`disk-clean` also sweeps superseded Cargo artifact groups (`deps/`, `build/`,
`native/`, `examples/`, `.fingerprint/`) in active targets while holding all
profile Cargo locks, retaining the newest hash per `(crate, unit)` and any hash
used within 24 hours so stale duplicate `.rlib`/`.rmeta`/binary hashes are
reclaimed and stop pinning old `cargo-cas-restore` hardlinks.

On Linux, `disk-clean` also removes stale unreferenced `~/.cache/mekugi-*` test
scratch directories (`mekugi-session-storage.*`, `mekugi-core-tests.*`,
`mekugi-native-acceptance.*`, `mekugi-protocol-tests.*`, `mekugi-native-test-tmp*`)
untouched for two hours, leaving `~/.cache/mekugi` and active process paths intact.

On Linux, the helper sweeps recognized artifacts in the retired shared target at
`~/.cache/cargo-target`, regardless of age. It keeps unmatched artifacts and
skips profiles if their existing Cargo locks cannot be held or their layout
cannot be safely inspected.
Do not start new builds against this retired path or use its outputs during cleanup.
Under `~/.cache/rust/targets`, cleanup removes a registered worktree target when
its checkout path or `.git` marker no longer exists and the wrapper is not using
the target. A missing manifest inside a live Git checkout does not qualify. Old
unproven targets without a worktree record and the shared sccache are retained. Dry-runs
acquire existing locks without creating lock files or deleting data.

After orphan and dead Rust target removal, when `~/.cache/rust/cas` (or
`CARGO_CAS_DIR`) and `cargo-cas-restore` are available, `disk-clean` runs
`cargo-cas-restore gc` (or `cargo-cas-restore gc --dry-run` in preview mode) to
prune unreferenced or over-budget CAS entries using short-phase `flock` locking
that spares active builds and readers.

Go caches are retained by default. On Linux, after permanently retiring an older
compiler release, preview and remove only its package archives:

```sh
disk-clean --dry-run --retired-go go1.27.3
disk-clean --retired-go go1.27.3
```

The option asserts that the named release is no longer needed. Stop its builds,
language-server/cache consumers and wrappers, and keep them stopped until cleanup
finishes. This Go-only mode skips the usual tool, npm, and Rust cleanup.
The helper does not infer retirement from age or from the default Go
version. It rejects current/newer releases, a `GOTOOLCHAIN` pin naming the retired
release, and external cache programs. It reads
the normal `GOCACHE` without building or downloading toolchains, and removes only
well-formed archives whose compiler header exactly matches the retired release.
Current-toolchain archives, action indexes, opaque data, executables and downloaded
modules stay intact. Using the retired release again requires rebuilding its cache.
Symlinked, foreign-owned and mounted paths are retained. Counts report allocated
bytes, which can differ from physical space reclaimed.

Active managed Rust targets (apart from stale incremental caches), shared
sccache, other compiler caches, and Cargo/Go dependency caches are retained. The helper also preserves installed Rust toolchains,
Docker and Apple container containers and volumes, session history, and recovery data. It does not perform
privileged system-log cleanup.

Dry-run does not invoke mutating npm verification or Bun cache removal. Execution continues after an
individual step fails, reports the failure, and exits nonzero. Available-space
changes include concurrent filesystem activity and are not a sum of cache sizes.
