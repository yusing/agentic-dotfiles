# Changelog

## 1.2.3

Send bootstrap compiler output to stderr to keep fingerprint stdout clean.

## 1.2.2

Append setup-owned command locations (including Cargo's bin directory) when
`cargo` is absent from the caller's PATH, fixing non-interactive Git hooks and
cron runs where `bun` and `scriptc` are already on PATH.

## 1.2.1

Resolve Mise shims to the selected scriptc executable so shim and activated
shell paths reuse the same compiler engine.

## 1.2.0

Build the compiler engine with scriptc. Cache it by compiler, target, linker,
runtime pack, and source inputs.

## 1.1.1

Use Bun's executable identity rather than its PATH spelling in the bootstrap
digest, reusing the engine across setup and Git-hook environments.

## 1.1.0

Keep a content-keyed compiled build engine current, then use it to rebuild missing,
non-executable, or changed user-owned binaries without replacing working outputs
after failures. Find setup-managed compilers when either Bun or scriptc is absent
from the caller's PATH, preserving caller-selected tool precedence.

## 1.0.4

Build the fork-aware session context hook.

## 1.0.3

Compile the active hook set.

## 1.0.2

Install locked parser dependencies and compile the home-path rewrite helper.

## 1.0.1

Pass `--ffi .codex/hooks/lib/flock.ffi.json` only when the hook source
imports `locked_state.ts`.

## 1.0.0

Initial versioned compile helper for user-owned hook and helper binaries.
