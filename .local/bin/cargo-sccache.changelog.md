# Changelog

## 1.3.2

Run under Bash instead of `/bin/sh`. Dash drops environment variables whose
names are not shell identifiers, so `CARGO_BIN_EXE_<name>` for a hyphenated
binary never reached rustc and `env!` failed in integration tests.

## 1.3.1

Keep Cargo's nested workspace compiler (including Clippy) ahead of
path-remapping flags. Preserve caller flag precedence and compiler-cache
remapping for ordinary Rust builds.

## 1.3.0

Normalize Git checkout paths (including linked worktrees) to `/checkout` via
`--remap-path-prefix` and per-invocation `SCCACHE_BASEDIRS`, and remap `OUT_DIR`
for workspace crates, so workspace libraries reuse sccache entries across
worktrees without static per-repo basedir configuration.

## 1.2.0

Generalize generated `OUT_DIR` path remapping from `serde` and `serde_core` to
all crates.io registry and Cargo git-checkout dependencies so crates such as
`thiserror`, `aws-types`, `libsqlite3-sys`, `mime_guess`, and `v8` keep
identical `.rmeta` metadata and downstream sccache hits across worktrees.

## 1.1.0

Route new calls through the shared cache in client-side mode when the
compiler path stalls. See the [watchdog diagnostics](../lib/cargo-sccache/CHANGELOG.md).

## 1.0.0

Keep downstream compiler cache entries reusable when crates.io releases of
serde and serde_core include the same generated source from different targets.
