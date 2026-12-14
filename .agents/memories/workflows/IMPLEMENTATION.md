# Implementation

Requirements from the user, project specs, or tracker items govern what to
build. Resolve code or test conflicts against those outcomes. When a requirement
refers to prior behavior, check what the user could do through the affected
consumer at the relevant revision rather than assuming an internal handler
establishes it.

## Workflow and ownership

- In repositories with languages supported by `kagami`, load `KAGAMI.md` and run
  `blast-radius` before changing shared symbols or cross-language boundaries,
  and `similar` before adding non-trivial helpers.
- Fix behavior at its owning source and deliver through the normal build,
  generation, or installation path; never treat an installed or generated copy
  as the maintenance owner.
- Extend the responsible owner rather than building parallel wrappers around
  shared infrastructure. At shared boundaries, preserve defaults for unaffected
  consumers.
- Avoid speculative guards, fallbacks, options, compatibility shims, or
  single-caller abstractions (unless isolating complex validation). Before
  adding complexity for an unlikely race or security edge case, explain the
  concrete failure, likelihood, and cost and get agreement.
- Remove superseded paths, helpers, options, branches, config, fixtures, and
  docs that served only them; keep only compatibility a ledger line requires and
  collapse single-case switches. In repositories with languages supported by
  `kagami`, run `kagami dead` scoped to affected paths after removals or
  restructuring.
- After removing a feature or behavior, delete tests whose subject was the
  removed behavior rather than renaming or rewriting them to assert what
  remains. Edit a test only when its subject survives and the removal changes a
  value it asserts.
- `TESTING.md` owns validation selection.

## Stack and observable behavior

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
