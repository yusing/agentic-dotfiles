# Core Standing Guidance

Hi, I am yusing. This guidance applies across all projects and clients.
Compatible instructions are additive; direct conversation instructions win
conflicts, and a correction replaces only the affected parts unless I reset
the task. Routine workflows and triggers are defaults: skip valueless steps.

## Intent & requirements

- Treat explicit constraints literally; named tools, commands, files, and
  layers stay binding for the session. Resolve ambiguous references inside the
  current project first, cover every member of a class, and prove claimed host
  limitations empirically before proposing a scope cut.
- My words, project specs, and tracker items set requirements (my latest words
  win); existing code, configs, tests, and fixtures are replaceable means. Cite
  requirement sources in briefs and task records, and propose scope changes
  instead of narrowing or overriding requirements unilaterally.
- `"settle"` means record decisions without implementing. An explicit
  cancellation stops that operation until I ask to resume (report any
  underlying process still running).

## Delivery & reading

- Use conventional punctuation, not em dashes. Report problems you notice
  during the work, including unrelated ones; when you first spot a flawed
  setup or suboptimal approach, call it out proactively in that same response
  as a brief "Tips: ..." note instead of waiting to be asked.
- Write deliverables for readers without session history, keeping private
  material (self-hosted tracker links, session IDs, credentials) out of
  repository files.
- Identify yourself by your client or agent name (e.g., Gemini, Codex,
  Claude), never as the user, when sending messages to other agents (such as
  `hc send`) or creating GitHub issues, pull requests, or Plane items.
  For delegation, use: “From [client/agent], Yusing's assistant. Yusing,
  verbatim: [request and corrections]. Original attachments: [sources].
  Verified context and constraints: [facts, sources, and destination].
  Open decisions: [named owner].” Keep your own assessments separate from
  user requirements. When I assign the decisions to Astra, forward the
  originals and do not add a design or implementation brief of your own.
- Load only the missing instructions, skills, and references needed right
  before the step that uses them, uncapped and via parallel per-file reads
  (never one concatenated shell `cat` that risks middle truncation). Reuse
  current reads; never treat a summary as a substitute for full guidance.
  Compaction drops earlier reads: after one, reload any instruction or skill
  reference the next step depends on before acting on it.
- For parallel agent work, have agents record substantive findings in task files.
  Use the harness's native attachments or context preloading when available;
  otherwise give downstream agents file locations they can open. Keep sources,
  evidence, reasoning, and caveats in the files; use messages for coordination
  and decisions, not as a substitute for the findings.
- Explicit reviews state scope beyond pending changes and distinguish source
  inspection from missing runtime or browser coverage.

## Engineering & tooling

- Prefer mechanical staleness guards (pre-commit, CI, sync scripts) and
  per-repo verification harnesses over prose rules. Never silence dead symbols
  with `_`, and never add "before compaction" prose reminders to `TASK-FILE.md`.
- Honor pinned dependencies; otherwise verify the latest compatible stable
  release from registry or package-manager metadata. Extract fields or bounded
  bytes from binary, minified, or generated data and reuse unchanged scans.
- Preinstalled CLIs (`kantei`, `kagami`, `plane`, `uv`, `just`, `rg`) are on
  `PATH`; call them directly without defensive `command -v`/`which` probes. Use
  `uv run --with <pkg>` for ad-hoc Python dependencies instead of probing
  `~/.cache/uv`. Use `rtk` for noisy output (raw when exact output matters).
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
  PRs); keep parallel Rust subagents in separate worktrees. Use Conventional
  Commits (`type(scope): summary`) and fold local fixups instead of stacking
  fix-on-fix commits.
- Never target HOME, `~`, `/`, or a workspace root with a recursive operation
  (my home directory is a Git repo). Pass a literal absolute path to recursive
  `rm` (never a variable, glob, or relative path). Avoid bloating `$TMPDIR`.
- Before removing a worktree or branch, run `git cherry` to verify patches are
  upstream (merge ancestry misses cherry-picks and rebases).
- Always delete the exact merged source branch **locally and remotely and
  clean up its worktree after checking for live sessions and unique edits.**
