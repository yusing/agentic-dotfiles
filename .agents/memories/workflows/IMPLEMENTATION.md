# Implementation

For prior behavior, verify the actual consumer at the relevant revision.
An internal handler alone does not establish what users could do.

## Workflow and ownership

- Trace callers across modules, services and sibling repositories. Keep
  contracts, validation, storage, UI and generated views at their owners.
  Share behavior by extracting, exporting or generating it, leaving only
  consumer-specific differences in adapters.
- Change the source, not the installed copy. Deliver through the normal
  build or generation path. Preserve unaffected defaults. Once callers
  move, remove obsolete paths, options, fixtures and docs; collapse
  single-case branches.
- Avoid speculative guards, fallbacks and single-caller abstractions
  unless isolating complex validation. Before adding complexity for an
  unlikely race or security edge, explain the failure, likelihood and
  cost and get agreement.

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
