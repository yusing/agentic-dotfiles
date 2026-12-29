# Implementation

Requirements from the user, project specs, or tracker items govern what to
build. Resolve code or test conflicts against those outcomes. When a requirement
refers to prior behavior, check what the user could do through the affected
consumer at the relevant revision rather than assuming an internal handler
establishes it.

## Workflow and ownership

- Keep one source of truth and one implementation for every feature, contract,
  and mechanism (schemas, instructions, validation, serialization, persistence,
  UI components, and projection). Trace callers and check for an existing owner
  across modules, services, UI placements, and sibling repos before adding
  another path.
- When another consumer or boundary needs existing behavior or contracts,
  extract, export, generate, or delegate to the owning source (keeping only
  thin consumer-specific adapters or deltas) instead of copying logic,
  re-implementing it, or adding a parallel fallback. Fix the owning source, not
  an installed or generated copy, and deliver through the normal build,
  generation, or installation path while preserving defaults for unaffected
  consumers.
- Avoid speculative guards, fallbacks, options, compatibility shims, or
  single-caller abstractions (unless isolating complex validation). Before
  adding complexity for an unlikely race or security edge case, explain the
  concrete failure, likelihood, and cost and get agreement.
- Remove superseded, duplicate, or fallback paths, helpers, options, branches,
  config, fixtures, and docs once callers use the canonical owner; keep only
  compatibility a ledger line requires and collapse single-case switches.
- `TESTING.md` owns validation selection and test lifecycle rules.

## Stack and observable behavior

- After releasing Mise-managed tools, bump and commit
  `~/.config/mise/mise.lock`.
- Implement performance-critical logic in Rust (`time`, not `chrono`) under
  thin Python shells.
- For Rust projects, prefer `debug = 1` in the workspace `Cargo.toml` under
  `[profile.dev]` to keep line numbers while shrinking dev and test binaries.
- For JavaScript/TypeScript, use Bun/Bunx for execution, tests, installs,
  scripts, and documented commands unless the project pins another runtime or
  package manager, and lazy-load heavy conditional modules where needed.
- Explain required rejections through the owning interface; nonessential
  failures must not fail the primary operation.
- Keep machine-readable stdout clean. Put auxiliary CLI progress on stderr
  (newline-delimited when redirected, cleared in interactive terminals before
  results or errors).
- Use semantic theme tokens; add missing roles at the owner and preserve
  supported themes and custom-theme fallbacks.
