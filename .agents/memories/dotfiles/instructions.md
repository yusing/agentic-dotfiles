# Instruction surfaces

This is the path index for static instruction files. The user manages every file
under `Paths`. That list does not describe their contents. Configuration selects
the active surfaces; installed copies and reference dumps are not interchangeable owners.

Review `.claude/CLAUDE.md` and `.claude/instructions/` when their Codex
counterparts change. Adapt to Claude Code rather than copying Mekugi
specifics such as the Markdown line limit.

## Layers and loading

| Layer | Delivery and readers |
| --- | --- |
| Base | Selected model; no `model_instructions_file` override. |
| Standing | Client adapter and shared `CORE.md`. |
| Workflow selection | `.agents/memories/INDEX.md` |
| Codex and Claude roles | SessionStart: main; SubagentStart: child. |
| Dispatch and model routing | Client adapter and delegation documents |
| Home config | `dotfiles/README.md` on demand, not ancestor prompts. |

Check `claudeMdExcludes` in Claude settings for excluded clients and
worktree copies, and Claude delegation guidance for Explore/Plan.
For dynamic delivery see `hooks.md`; for inheritance see
`codex-lifecycle.md`.

## Paths

- `.agents/memories/dotfiles/README.md`
- `.agents/memories/dotfiles/*.md`
- `.codex/config.toml` (client settings)
- `.codex/AGENTS.md`
- `.agents/memories/INDEX.md`
- `.agents/memories/workflows/*.md`
- `.agents/instructions/MAIN.md` (client-neutral)
- `.codex/DELEGATION.md`
- `.codex/MODEL-ROUTING.md`
- `.codex/SUBAGENT.md`
- `.codex/INSTRUCTION-AUTHORING.md`
- `.skills-mgr/.skills-mgr.json` (managed skill registry)
- `.skills-mgr/skills/*/SKILL.md` and their resource files
- `.codex/agents/*.toml`
- `.claude/CLAUDE.md` (Claude harness adapter; standing rules live in `.agents/memories/CORE.md`)
- `.claude/instructions/*.md` (Claude adaptations of the `.codex/` task documents)
- `.codex/skills/` (user-maintained content only)
- `.skills-mgr/skills/`

For a managed skill, check `.skills-mgr/.skills-mgr.json` for its activation rule and edit
`.skills-mgr/skills/<name>/SKILL.md`, not a client-local installed copy or placeholder.
For a remote-managed skill, that registry's remote reference identifies its record under
`.cache/skills-mgr/remote-skills/entries/`. The record locates the fetched body; local edits are
owned by `.skills-mgr/skills/.remote-patches/<reference-key>.patch` and applied by skills-mgr.
Do not edit the fetched cache or generated placeholders. Verify the layered body through get.
Uninstall a remote skill with the selection interface's `u` action (`skills-mgr -g` for a global
entry). It removes the registry entry, remote patch, cached record and override, and placeholders;
removing only the registry entry leaves the cached skill discoverable through get.
Registry metadata identifies each maintained body and its activation. Skill authoring can read that
owner directly without searching other stores.

Managed-skill update automation lives in `.local/lib/agent-tools-maintenance/agent-tools-maintenance.ts`;
its per-skill update prompts live in the adjacent `repair-prompt.ts`. These are additional
consumers when removing or replacing a managed skill, alongside selection and placeholders.
Remove a retired skill's dedicated updater and prompt with its owner, while retaining historical
maintenance records.

### Antigravity

Antigravity loads its own standing guidance from `.gemini/AGENTS.md`. It routes
only the main agent to `.agents/instructions/MAIN.md`. The shared memory
index routes task tracking.
The generator embeds `.gemini/SUBAGENT.md` in the named subagent prompts, not
in the standing instructions or session hook. `.gemini/DELEGATION.md` owns
native subagent invocation. CLI settings live in
`.gemini/antigravity-cli/settings.json`.

Generate `.gemini/config/agents/*.md` from the Codex role sources with
`.local/bin/sync-agent-ports agy`; append `--check` to detect drift. The
generator adapts the role bodies and tool lists for Antigravity. The roles
cannot delegate through native tools, and the brief-only council role has
no terminal tool. Claude's per-role shell guard does not port: the remaining
shell boundary is expressed in the role prompt. Antigravity's global
discovery folder can also be read by the Antigravity App.


## Generated and imported surfaces

- `.claude/agents/*.md` is generated from `.codex/agents/*.toml` by
  `.local/bin/sync-agent-ports claude`.
  `agent-ports.md` owns the port map and drift check.
- `.config/kilo/agent/*.md` is generated from `.codex/agents/*.toml` by
  `.local/bin/sync-agent-ports kilo`; `agent-ports.md` owns the
  port map and drift check.
- `.codex/skills/.system/` is imported Codex system content, excluded from the repository.
  Keep local overrides at their managed owner; imported files remain upstream-owned.
- Hook-delivered instructions are mapped in `hooks.md`; this static index does not establish hook coverage.
