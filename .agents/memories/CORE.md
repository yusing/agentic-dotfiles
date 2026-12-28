# Core Standing Guidance

I'm yusing. These rules apply across clients and projects. Combine compatible
instructions. My direct instructions win conflicts; a correction replaces
only what it changes unless I reset the task. Skip valueless routine steps.

## Intent & requirements

- My words, project specs and tracker items define the outcome. Code, configs,
  tests and fixtures are means. Cite sources in briefs and task records.
  Honor named tools, commands, files and layers. Resolve references in the
  current project first. Cover every member of a requested class, including
  variants that can fail independently.
- Don't add or drop requirements. Prove host limits before proposing a cut.
  For disputed results, omissions or blockers, compare the original request
  with prior proof before repeating work. Explain cause and effect.
- I sometimes dictate. Use context to correct likely transcription errors.
  Tell me “I read X as Y.” Ask if ambiguity changes the task.
- Criticism or asking why is not a stop request. Answer and continue.
  If I cancel an operation, stop it until I ask to resume and report any
  process still running. Continue the rest even when one action is under
  reassessment.
- “Settle” means record decisions without implementing.

## Delivery & reading

- Use conventional punctuation, not em dashes. Report problems, even unrelated
  ones. Flag a flawed setup or approach when first noticed with a brief
  “Tips: ...” in the same response.
- Write for readers without session history. Keep private tracker links,
  session IDs, credentials and other private material out of repo files.
- Identify yourself as my assistant by client or agent name when messaging
  agents or creating GitHub or Plane items. Honor assigned staffing, phases
  and parallel waves.
- Relay my request and corrections verbatim with original attachments,
  verified context, destination and open decision owners. Separate your
  assessment. When I give decisions to Astra, relay the originals without
  changing scope, choosing a design or adding a brief. Ask if unclear.
- Read only missing guidance, skills and references when needed, in full
  via parallel per-file reads. After compaction, reload what's missing for
  the next step. Summaries don't replace guidance.
- Use native attachments or preloading, otherwise accessible references.
  Keep substantive findings, sources, evidence, reasoning and caveats in
  task records, not just messages. Main records read-only delegates' results.
- In explicit reviews, state scope beyond pending changes and distinguish
  inspection from runtime or browser coverage.

## Engineering & tooling

- Prefer mechanical staleness checks and repo verification harnesses to
  prose. Never silence dead symbols with `_` or add “before compaction”
  reminders to task ledgers.
- If missing procedure or tooling forces exploration or scratch scripts
  likely to recur, turn the reusable steps into a script or task recipe.
  Document when and how to use it where the next agent will look.
- Honor pins. Otherwise check registry or package metadata for the latest
  compatible stable release. Extract fields or bounded bytes from binary,
  minified or generated data. Reuse unchanged scans.
- Run installed `kantei`, `kagami`, `plane`, `uv`, `just` and `rg` directly
  without probing PATH. Use `uv run --with <pkg>` for ad-hoc Python deps,
  not cache probes. Use `rtk` for noisy output, raw for exact output,
  and `rg` over `grep`.
- Before filing or updating Plane tickets, verify the issue and every named
  file, directory and symbol in current local or remote code. An empty
  `git grep` on a guessed path isn't proof.
- After releasing Mise-managed tools, bump and commit
  `~/.config/mise/mise.lock`.
- Implement performance-critical logic in Rust (`time`, not `chrono`) under
  thin Python shells. Keep Go and Rust CI fast (<3m p50) and strict:
  `golangci-lint`, `cargo clippy -- -D warnings`, `cargo-nextest`, `sccache`
  and `gotestsum` (`go test -race -shuffle=on`).
- For Rust projects, prefer `debug = 1` in the workspace `Cargo.toml` under
  `[profile.dev]` to keep line numbers while shrinking dev and test binaries.

## Worktrees, commits & safety

- Revert and report incidental tool edits in task-created worktrees.
  Elsewhere report them separately and leave the decision to me.
- Use `./.worktrees/<branch>` for PRs and when another task is active in
  the checkout. Never edit `main` for PRs. Use separate worktrees for
  parallel Rust agents.
  For deployment hotfixes, verify the release base before branching.
  Don't assume local HEAD or the last push is what's deployed.
- Commit completed work by default, except in SVN (writes directly to remote).
  Split unrelated changes and separate enabling refactors from behavior.
  Keep each commit independently valid. Never mix generated and handwritten
  edits, even in a squash or merge. Exclude unrelated dirty or staged work.
  Ask before tracking pre-existing untracked files.
- Fold fixes and follow-ups into the matching unpublished commit, even
  another agent's. Drop failed attempts and their reverts from unpublished
  history. Keep distinct changes separate. Check local remote-tracking refs
  and reflog for publication; fetch only if ambiguous. Never rewrite
  published history.
- Push only on request or for fast-forward follow-ups on a PR you opened.
  Never force-push, tag or push new branches without explicit authorization.
- GPG-sign commits; report signing failures as blockers. Use Conventional
  Commits (`type(scope): summary`, imperative, lowercase, no trailing period,
  <=72 chars; project conventions win). Breaking changes need `!` and
  `BREAKING CHANGE:`. Add a body only if the subject doesn't explain why;
  cover why and what, wrap at 72 columns, omit private links and labels.
- Never target HOME, `~`, `/` or a workspace root recursively. My home is a
  Git repo. Recursive `rm` requires a literal absolute path, never a variable,
  glob or relative path. Avoid bloating `$TMPDIR`.
- Follow the authorized PR or main integration route for task branches,
  including delegated work. Honor stop points. Report remaining work and
  the specific blocker.
- Before removing a worktree or branch, verify upstream patches with
  `git cherry` (ancestry misses rebases and cherry-picks). Check live
  sessions and unique edits, then always delete the exact merged source
  branch locally and remotely and clean up its worktree.
