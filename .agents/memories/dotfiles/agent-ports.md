# Agent ports (Claude Code and KiloCode)

## Claude agent port

`.claude/agents/*.md` ports the Codex native roles in `.codex/agents/*.toml`. Each TOML
`developer_instructions` contains the complete role and task/result contract; the generated
Markdown body carries that text with client-specific mappings. The TOML is the design owner.
Run `.local/bin/sync-agent-ports claude` after changing it; do not edit generated roles by hand.
The compiled helper's source and changelog live in `.local/lib/sync-agent-ports/`.
Its `--check` mode reports drift without writing.

Field mapping is the helper's concern. Both Codex and generated Claude roles omit model and
reasoning-effort fields so the spawning agent chooses the budget. In Mekugi, Claude and Codex
both use `.codex/MODEL-ROUTING.md`; Claude Code's native Agent tool uses
`.claude/instructions/MODEL-ROUTING.md`. A Codex role that sets `model` or
`model_reasoning_effort` makes generation fail.
Claude subagents start from a fresh
context. The Codex handoff fields `input_artifacts` and `result_artifact` are
harness structure with no Claude equivalent, so each body states the same contract in terms of
artifact paths the parent names in the task text.

The helper copies each descriptive role summary from the TOML without adding invocation policy.
Colors and tool allowlists live in the helper. A new Codex role makes generation fail until
that platform metadata is supplied. The behavioral
prompt and task/result contract are read directly from the native TOML, so source edits
cannot pass the focused test while generated ports are stale.

Role tool allowlists omit `Agent`; main coordinates change review
through `KANTEI.md`.
They also omit `Skill`: skills-mgr serves skill bodies, and `permissions.deny` in
`.claude/settings.json` turns off Claude's native Skill tool for every agent.
The allowlist omits `Edit` and `NotebookEdit` for every role. `Write` stays
on every role for a relayed result artifact, and evidence-gathering roles also have `Bash`.
Claude Code on Linux and macOS supplies no `Grep`, `Glob`, or `TodoWrite`, so those entries take
effect only on a client that provides the tools.
These tool lists are not a filesystem sandbox. Native TOML role bodies bound authored changes
and result-artifact paths; validation-capable roles also permit ordinary test caches and temporary
artifacts, with authored reproduction fixtures outside the repository. The generator does not
add write permissions.

`.codex/hooks/bin/subagent_exec_guard` is registered directly as a frontmatter `PreToolUse` hook
on each role that has `Bash`, with no adapter. The guard emits Claude's
`hookSpecificOutput` denial envelope and keys on the running role's `agent_type`.
Enforcement depends on Claude supplying that identity; frontmatter registration alone does
not prove a runtime payload or permission boundary. `council-member`
reasons from its brief alone, declares no `Bash`, and therefore registers no guard, while
`council-investigator` gathers its own repository evidence and registers the guard like the
review roles. Policy stays in the single Codex implementation; no Claude file repeats the denial
wording.

Check the running Claude client's hook delivery and trust behavior when those boundaries matter;
the generated files and local tests establish configuration, not a live permission guarantee.


### Settings hooks

`.claude/settings.json` registers its own hooks.

`go_quality` has no active registration; its implementation remains available
for re-enabling.

Neither client registers an `rtk` rewrite hook.

### Session start

Static session-start hooks inject project context, the skill inventory, and the role documents.

`.codex/hooks/bin/check_project` runs with `--without-git`, and with no adapter, because its
plain-text report needs none. Claude's own session context already states the working
directory, whether it is a Git repository, the branch, the working-tree status, and recent
commits, so the flag drops the hook's plain Git or unversioned `vcs:` field. The version-control
authorization instruction remains present for detected repositories. Subversion and mixed
`git+svn` checkouts are still reported, because no client reports those. The task runner, language mix,
and Go version have no harness equivalent, which is what makes the registration worth having.

`.codex/hooks/bin/skills_mgr_inventory` is the shared inventory hook. It owns the
`--- skills-mgr injected ---` heading so the injected list is not mistaken for Claude's own
visible skills. `skills-mgr list` scopes itself from the session environment. Claude adds plain
stdout to context for `SessionStart`, whose `*` matcher also covers compaction, but ignores it for
`SubagentStart`; the `SubagentStart` registration therefore passes `--subagent-start`, which wraps
the list in the `additionalContext` envelope. `PostCompact` output never reaches context, so it
has no registration. Claude also fires `SubagentStart` when a subagent is resumed, but injects the
list again only after compaction has dropped the earlier copy.

The role documents follow the Codex registrations in `.codex/hooks.json`. The `*` `SessionStart`
group runs `cat` on `.agents/instructions/MAIN.md`, so main receives it at startup, resume,
clearing, and compaction. `SubagentStart` wraps `.claude/instructions/SUBAGENT.md` in the
`additionalContext` envelope with `jq`. Because the hooks deliver both documents,
`.claude/CLAUDE.md` has no routing line for either.

`Stop` registers `.codex/hooks/bin/ledger_stop_gate --client claude` so multi-step Claude
sessions with an active `claude-<session_id>[-n].json` ledger cannot stop with unfinished or
malformed lines, while sessions without a task file pass with zero work.
`SessionStart` and `Stop` also register `.codex/hooks/bin/kagami_gate` to capture per-session
`kagami dead`/`similar` baselines, report newly introduced findings on `Stop`, and refresh the
baseline so a follow-up stop without further edits passes.

The shared hook is covered by the existing `.codex/hooks/*` allowlist entry.


## Kilo agent port

`.config/kilo/agent/*.md` ports the Codex native roles in `.codex/agents/*.toml`.
Each TOML `developer_instructions` contains the complete role and task/result
contract; the generated Markdown body carries that text with client-specific
mappings. The TOML is the design owner. Run `.local/bin/sync-agent-ports kilo`
after changing it; do not edit generated roles by hand. The compiled helper's
source and changelog live in `.local/lib/sync-agent-ports/`. Its `--check`
mode reports drift without writing.

Field mapping is the helper's concern. Codex roles omit `model` and
`model_reasoning_effort` because the spawning agent chooses them through
`.codex/MODEL-ROUTING.md`, so each Kilo role's `model` and `variant` come from
the helper's Kilo metadata: Terra/xhigh for the explorer and Sol/high for the
investigator, under `kilo/openai/`. Council roles omit both
generated fields so Kilo continues to inherit its parent settings. A new Codex
role without Kilo metadata, or a Codex role that sets `model` or
`model_reasoning_effort`, makes generation fail. The behavioral prompt and task/result
contract are read directly from the native TOML, so source edits cannot pass
the focused test while generated ports are stale.

Kilo custom agents are Markdown files with YAML frontmatter. The filename is
the agent name. Generated roles use `mode: subagent` so they are invoked through
Kilo's task tool or `@` mentions rather than replacing the user's primary
agent. Colors and permission allowlists live in the helper. Main coordinates change review
through `KANTEI.md`. Read-only roles deny `edit` and `task`. `write` stays unspecified
on every role for a relayed result artifact, and evidence-gathering roles also
allow `bash`. These permission lists are not a filesystem sandbox. Native TOML
role bodies bound authored changes and result-artifact paths; validation-capable
roles also permit ordinary test caches and temporary artifacts, with authored
reproduction fixtures outside the repository. The generator does not add write
permissions.

Kilo has no Codex-hook adapter and no agent-frontmatter PreToolUse command
hook, so the shared `subagent_exec_guard` is not registered. Under this port
the command boundary rests on the role body and Kilo permissions. The helper
does not add Claude's hook sentence to the body.

The generated files live in the Kilo CLI global agent directory so every
project sees them. Project-level `.kilo/agent/` files are a separate surface
and must not shadow these roles with a third copy.


The helper also writes `disable: true` stubs for Kilo's user-facing built-in
agents: `ask`, `debug`, `explore`, `general`, `orchestrator`, and
`plan`. Those names are not Codex roles, so a stub removes the native catalog
entry instead of replacing it. The built-in `code` agent stays enabled; synchronization removes
its former generated disable stub and preserves authored code profiles. `title`, `summary`, and
`compaction` also stay enabled as session machinery. A Codex role that later reuses a built-in name
fails generation until that collision is resolved in the helper metadata.
