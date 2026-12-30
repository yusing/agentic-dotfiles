# Hook architecture and owners

## Codex hook architecture

This is the repository map for dynamic hook ownership. It identifies owners without
copying the policies they own.

### Hook surfaces

- Active hooks are assembled from `.codex/hooks.json`, any inline hook configuration,
  and manifests for enabled plugins. All matching hooks from those sources run for the
  event. `.codex/config.toml` owns the feature flags that enable configured and plugin
  hooks; it is not the owner of their event-specific behavior.
- `.codex/hooks.json` registers repository-owned hooks: lifecycle event, matcher,
  command, timeout, and status message. An implementation file existing under
  `.codex/hooks/` is not by itself an active hook; it must be registered by an active
  configuration source.
- An enabled plugin manifest owns its plugin hook registrations and implementation
  references. Inspect effective enabled plugin manifests when mapping complete hook coverage
  rather than treating `.codex/hooks.json` as the whole registry.
- The registered implementation under `.codex/hooks/` owns its detection, state,
  decision, and injected wording. Hooks read event JSON from stdin and may deny an
  operation, add event-scoped context, or update session state.
- Hook coverage is limited to its registered events, matchers, supported command shapes,
  and lifecycle exemptions. Do not remove a whole-task invariant from `.codex/AGENTS.md`
  merely because a narrower hook touches the same subject.
- Conversely, do not keep an equivalent always-on copy of an event-scoped hook policy in
  the base prompt or `.codex/AGENTS.md`. The hook is the source of truth for the matched
  workflow; static guidance may contain only the broader invariant that remains necessary
  outside the hook's coverage.
- When static guidance and a hook would prescribe different behavior, fix the ownership
  boundary instead of relying on load order or apparent specificity. Harness mechanics
  belong in the base prompt, whole-task constraints in `.codex/AGENTS.md`, and event-
  conditional detection or enforcement in the hook.
- Inspect paired pre/post hooks together only when behavior crosses invocation and result
  handling. Otherwise change the single owning hook and its focused test. When moving a
  policy from static guidance into a hook, update coverage to assert both its presence in
  the hook and its absence from the static surfaces.

## Codex hook owners

- Shared infrastructure: `.codex/hooks/lib/session_scope.ts` owns session-id validation,
  digests, session-scoped state paths, spawned-agent scope digests, age-based pruning, and
  live command-session detection; `.codex/hooks/lib/shell_command.ts` owns shared shell
  tokenization, segmenting, `-c` payload extraction, command-substitution extraction, prefix
  stripping, and option skipping; `.codex/hooks/lib/hook_response.ts` owns denial and
  additional-context envelopes; `.codex/hooks/lib/locked_state.ts` owns private-directory
  creation and exclusive locks; and `.codex/hooks/lib/hook_runtime.ts` owns stdin JSON,
  `--version`, process spawning, and `runMain` so a hook binary can import another
  hook's policy without executing it. User-owned hook commands are the `scriptc` binaries under
  `.codex/hooks/bin/`.
- Session and subagent start: `.codex/hooks/bin/check_project` detects VCS, Git branches and
  HEAD commits, nested submodules, task runner, languages, and Go version. It lists each
  submodule path from the repository root, including nested checkouts, followed by its branch
  and 8-character HEAD prefix when present (`path@branch@<sha>`). The VCS line names the
  detected kind and worktree's Git branch, HEAD, and SVN revision when present, for example
  `git@branch@<sha>+svn@r<revision>`. Detached checkouts omit the branch; unborn branches
  omit the SHA. Its `--without-git` option omits
  the plain Git or unversioned VCS line for a client that already reports that state, and still
  lists those submodule commits. Exact `MEKUGI_ENVIRONMENT_FACTS=1` enables the same
  omission for a Mekugi process supplying environment facts. VCS write-authorization
  instructions remain present for detected repositories independently of fact omission;
  `.codex/hooks.json` injects root-session project
  context at startup and after context
  compaction or clearing while excluding session resume. `.codex/hooks/bin/session_start_context`
  skips the project check on fork startup when the transcript's first
  `session_meta` record has `forked_from_id`; unavailable metadata keeps the check enabled.
  Compaction and clearing still refresh root context. Its `--shared-memories` mode
  injects `CORE.md`, `INDEX.md`, and the cwd/repo-matched `<topic>.md`
  from `~/.agents/memories/` on `startup`, `compact`, and `clear` SessionStart
  events (skipping fork startups and doing nothing if the memory directory
  is absent). SubagentStart uses the same wrapper to
  deliver project context and role guidance, comparing each command's output with retained hook
  context in the child transcript. It suppresses only proven identical output from a complete
  transcript of at most 256 KiB. Missing, oversized,
  malformed, rolled-back, or unsupported history keeps delivery. The separate
  `.codex/hooks/bin/skills_mgr_inventory` command adds the `--- skills-mgr injected ---` heading
  for Claude, and its `--subagent-start` option emits the `SubagentStart` additional-context
  envelope; it is not the command currently registered by Codex.
- Directory changes: clients dispatching `CwdChanged` through
  `.codex/hooks.json` supply `previous_cwd` and `cwd`. The wrapper compares
  project facts without plain Git (already in environment facts) and topic
  memory. It skips unchanged output, including worktrees with the same
  context. It does not replay standing guidance, roles or session startup.
- Git checkout indexing: `.codex/hooks/bin/xerj_index` starts local XERJ
  indexing in the background and supplies the checkout's prefix without
  waiting for results. Linked worktrees share the primary checkout's prefix
  and journal. Verify worktree-only changes against local source.
  `CwdChanged` skips matching index roots and otherwise announces the new
  prefix or departure from Git. XERJ owns live refresh and watcher locking.
  Session entry retries cleanup of old worktree indexes. Background
  diagnostics go to `~/.xerj/agent-autoindex/<prefix>/index.log`.
  If the journal is inside the checkout, as in the home repository, the hook
  reconciles once per invocation because XERJ refuses to watch that layout.
  Codex and Claude register it on SessionStart and SubagentStart. Antigravity
  uses the first workspace on SessionStart. KiloCode does not register it.
- Codex and Claude run `.codex/hooks/bin/baseline_gate` on `SessionStart`
  and `Stop`. Startup launches a detached worker for `kagami dead`,
  `kagami similar` and optional Togi checks. State under
  `$XDG_STATE_HOME/baseline-gate` is separate per session, Git root and
  tool. `CwdChanged` records a transcript boundary and captures a baseline
  on first entry. Resume, compact and revisits keep existing baselines.
  Stop checks all edited checkouts, even outside Git. Completed receipts
  resolve against the cwd at edit time and must match a Git change.
  Kagami findings use receipt line ranges when available. A checkout
  first discovered via an external edit uses Git additions for comparison.
  A receipt in `.worktrees/<name>/` can match a path committed on the root
  checkout. Missing transcripts, visits and commands alone claim nothing.
  A tool version change seeds a new baseline without blocking.
  - To opt in from a UI repository, run
    `git config --local baseline.togiBuild storybook-static` (or `dist`).
    Use a build path relative to the Git root. Disable with
    `git config --local --unset baseline.togiBuild`.
  - Build before startup and rebuild after edits. The hook never builds.
    Togi compares the build. Findings with a source must match edits;
    findings without a source remain build-level signals.
    Wait for the initial capture before replacing a build to avoid
    including your changes in the baseline. Stop can take several minutes.
- Tool guards: `.codex/hooks/bin/subagent_exec_guard` implements the container and
  orchestration command boundary for spawned agents, keyed on the event's `agent_type`.
  It has no Codex registration. Claude registers it through Bash-capable role frontmatter.
  These matcher strings alone do not prove
  coverage of every client tool or command wrapper. Check the client's hook-name mapping when
  a tool surface changes.
- Subagent command boundary: Codex re-applies the parent turn's permission profile and
  approval policy after a role layer, so `sandbox_mode` and `approval_policy` in
  `.codex/agents/*.toml` have no runtime effect and must not be declared there.
  `.codex/hooks/bin/subagent_exec_guard` enforces its matched command boundary only in clients
  that register it and only when the event identifies the running role. Codex does not register
  this hook. Events without a spawned-role identity are exempt; a spawned
  `default` role is still restricted. Task authorization and runtime permissions remain applicable.
  Every role prompt
  states the boundary: recognized read-only container and orchestration inspection is allowed;
  mutations, process control, and unclassified commands stay root-owned. Blocked commands
  are reported with their purpose and passing evidence in the assigned result format.
  `.agents/memories/workflows/TESTING.md` owns validation requirements; `.agents/memories/workflows/IMPLEMENTATION.md` owns
  implementation craft.
- `.codex/hooks/bin/environment_watch` combines branch changes and
  resource warnings in one response. Only resource warnings include a
  snapshot of CPU, RAM, free space per device and session temp usage.
  Reuse the latest sample between checks. Pre-tool snapshots are silent.
  Codex and Claude sample at session start and after tools, including
  Claude failures. Antigravity samples at startup and before model calls.
  No daemon runs between events. Outside Git, resource warnings still work.
  - CPU and RAM share a locked sample across sessions. CPU must average
    at least 90% over 10 to 120 seconds. RAM must reach 90% on two such
    consecutive samples. Linux uses procfs CPU counters and MemAvailable;
    macOS uses CPU counters and free plus inactive pages. Each alert
    requires recovery below 80% and five minutes since the last warning
    before repeating. Recovery itself is silent.
  - Each new CPU or RAM alert includes up to three processes per ranking:
    share of host CPU and resident memory (RSS). Linux keeps only PID,
    start time and CPU ticks for the previous interval in
    `process-ticks.json`. macOS uses the recent CPU estimate from `ps`.
    Show process names and PIDs, not command arguments. Storage and Git
    notifications alone do not trigger rankings.
  - Check workspace, `TMPDIR`, `/tmp` and `/dev/shm` once per filesystem.
    Warn below 2 GiB, 1 GiB, 500 MiB and 250 MiB free. On mounts smaller
    than 4 GiB, scale those tiers to start at 20% free. Keep per-device
    watermarks and the shared CPU/RAM sample in
    `$XDG_STATE_HOME/tmp-storage-warn`. Set `ENV_WATCH_PROC_ROOT` for an
    alternative Linux procfs mount.
  - Sample `$SESSION_TMP` with `du` at most every 30 seconds. Warn above
    250 MiB, 500 MiB and each GiB. Re-arm storage alerts after 128 MiB
    of recovery, scaled with free-space tiers on small mounts.
    `tmp_cleanup_gate` still owns stop enforcement.
- The same watcher tracks the repository's
  default branch (`main`, `origin/HEAD`, or `master`) per session and repo common
  dir under `$XDG_STATE_HOME/main-branch-watch`. On `PostToolUse` (and `SessionStart`
  resume/compact), it reports advances, rewrites and rewinds. Advances
  list commits with Central attribution when available. Rewrites and
  rewinds compare the two tips, highlight paths overlapping local work
  and include a Git inspection command for changed trees, not a patch.
  Only a recorded ref transition identifies the rewriting session.
  Worktree ancestry and pre-tool snapshots suppress self-notifications.
  Codex and Claude register it on `SessionStart`, `PreToolUse`, and
  `PostToolUse` (plus `PostToolUseFailure` in Claude).
- Go quality is disabled: no registrations remain in `.codex/hooks.json` or
  `.claude/settings.json`. The `.codex/hooks/bin/go_quality` implementation
  remains available for re-enabling.
- Neither Codex nor Claude registers an `rtk` rewrite hook.
