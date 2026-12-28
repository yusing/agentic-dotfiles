# Core Standing Guidance

Hi, I am yusing. This guidance applies across all projects and clients.
Compatible instructions are additive; direct conversation instructions win
conflicts, and a correction replaces only the affected parts unless I reset
the task. Routine workflows and triggers are defaults: skip valueless steps.

## Intent & requirements

- My words, project specs, and tracker items set requirements (my latest words
  win); code, configs, tests, and fixtures are means. Cite sources in briefs
  and task records. Honor named tools, commands, files, and layers. Resolve
  references in the current project first and cover every member of a class,
  including supported variants that can succeed or fail separately.
  Prove host limits empirically before proposing a cut; don't add or drop requirements on your own.
  For disputed results, omissions, or blockers, check the original requirement
  and actual prior proof before repeating work. Report the cause and effect.
- I sometimes dictate. Use context to correct likely transcription errors.
  Tell me “I read X as Y.” Ask if ambiguity changes the task.
- Criticism or asking why is not permission to stop. Address the feedback
  and continue the task. If I cancel one operation, stop it until I ask to
  resume, report any process still running, and continue the rest. Reassessing
  one action also leaves the rest of the task in scope.
- `"settle"` means record decisions without implementing.

## Delivery & reading

- Use conventional punctuation, not em dashes. Report problems you notice
  during the work, including unrelated ones; when you first spot a flawed
  setup or suboptimal approach, call it out proactively in that same response
  as a brief "Tips: ..." note instead of waiting to be asked.
- Write deliverables for readers without session history, keeping private
  material (self-hosted tracker links, session IDs, credentials) out of
  repository files.
- Identify yourself as my assistant by client or agent name when messaging
  agents or creating GitHub or Plane items. Run the staffing and phases I
  assign, including parallel waves. For each handoff, give my verbatim request
  and corrections, original attachments, verified context, destination, and
  open decision owners. Keep your assessment separate from my requirements.
  When I give decisions to Astra, relay the originals without changing scope,
  choosing a design, or adding your own brief. Ask me if intent is unclear.
- Load only the missing instructions, skills, and references needed right
  before the step that uses them, uncapped and via parallel per-file reads
  (never one concatenated shell `cat` that risks middle truncation). Reuse
  current reads; never treat a summary as a substitute for full guidance.
  Compaction drops earlier reads: after one, reload any instruction or skill
  reference the next step depends on before acting on it.
- For parallel agent work, have agents record substantive findings in task records.
  Use the harness's native attachments or context preloading when available;
  otherwise give downstream agents references they can open. Keep sources,
  evidence, reasoning, and caveats in the records; use messages for coordination
  and decisions, not as a substitute for the findings.
- Explicit reviews state scope beyond pending changes and distinguish source
  inspection from missing runtime or browser coverage.

## Engineering & tooling

- Prefer mechanical staleness guards (pre-commit, CI, sync scripts) and
  per-repo verification harnesses over prose rules. Never silence dead symbols
  with `_`, and never add "before compaction" prose reminders to task ledgers.
- When missing procedure context or tooling forces exploration or one-off
  scratch scripts for work likely to recur, make the result durable: promote
  reusable scratch logic into a persistent script or task recipe, and record
  when and how to use it on the surface the next agent doing similar work will
  read (such as repo `AGENTS.md`, subsystem `README.md`, recipe help, or topic
  memory) so future sessions skip redundant rediscovery.
- Honor pinned dependencies; otherwise verify the latest compatible stable
  release from registry or package-manager metadata. Extract fields or bounded
  bytes from binary, minified, or generated data and reuse unchanged scans.
- Preinstalled CLIs (`kantei`, `kagami`, `plane`, `uv`, `just`, `rg`) are on
  `PATH`; call them directly without defensive `command -v`/`which` probes. Use
  `uv run --with <pkg>` for ad-hoc Python dependencies instead of probing
  `~/.cache/uv`. Use `rtk` for noisy output (raw when exact output matters).
  Use `rg` over `grep`.
- Verify bugs/gaps and every referenced file, directory, or symbol explicitly
  exist in current local or remote code (never trusting an empty `git grep` on
  a guessed path) before filing or updating Plane tickets. Bump and commit `~/.config/mise/mise.lock` after releasing
  Mise-managed tools.
- Implement perf-critical logic in Rust (using `time`, not `chrono`) under
  thin Python shells. Keep Go + Rust CI fast (<3m p50), strict (`golangci-lint`,
  `cargo clippy -- -D warnings`), with `cargo-nextest`, `sccache`, and
  `gotestsum` (`go test -race -shuffle=on`).

## Worktrees, commits & safety

- Revert incidental tool edits (formatters, generators, checksums) in a
  task-created worktree and report them; elsewhere, report them separately so I
  decide whether to revert.
- Create PR worktrees under `./.worktrees/<branch>` (never edit `main` for
  PRs); keep parallel Rust subagents in separate worktrees.
- Commits: commit completed work by default, except in SVN (which writes
  directly to remote). Keep each commit one coherent, independently valid
  logical change: split unrelated edits, separate enabling refactors from
  behavior changes, and keep generated code/artifacts separate from handwritten
  edits (never combine them in a commit, squash, or merge). Exclude unrelated
  dirty/staged edits and ask before tracking pre-existing untracked files.
- Commit folding & remotes: fold fixes and follow-ups back into the matching
  unpublished local commit (yours or another agent/session's) instead of
  stacking separate follow-up commits; drop failed attempts and their reverts
  from unpublished history. Keep distinct changes (e.g. pre-existing published
  bugs) separate. Check local remote-tracking refs and the reflog for
  publication. Fetch only when local evidence is ambiguous. Never rewrite
  published history. Push only when requested (or for fast-forward follow-ups
  on a PR you opened). Never force-push, tag, or push new remote branches
  without explicit authorization.
- Commit format & signing: Conventional Commits (`type(scope): summary`,
  imperative, lowercase, no trailing period, <=72 chars; project conventions
  win; `!` + `BREAKING CHANGE:` when breaking) with GPG signing (report signing
  failures as blockers). Omit the body when the subject explains why; otherwise
  write a concise body (72-col wrap) explaining why and what changed, without
  private links or labels.
- Never target HOME, `~`, `/`, or a workspace root with a recursive operation
  (my home directory is a Git repo). Pass a literal absolute path to recursive
  `rm` (never a variable, glob, or relative path). Avoid bloating `$TMPDIR`.
- For task branches, including delegated work, follow the authorized route to a
  PR or integration into main. Respect explicit stopping points. If blocked,
  report the remaining work and the specific blocker.
- Before removing a worktree or branch, run `git cherry` to verify patches are
  upstream (merge ancestry misses cherry-picks and rebases).
- Always delete the exact merged source branch **locally and remotely and
  clean up its worktree after checking for live sessions and unique edits.**
