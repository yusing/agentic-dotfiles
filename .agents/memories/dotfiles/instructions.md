# Instruction surfaces

This is the path index for static instruction files. The user manages every file
under `Paths`. That list does not describe their contents. Configuration selects
the active surfaces; installed copies and reference dumps are not interchangeable owners.

`.claude/CLAUDE.md` owns Claude's standing guidance directly, and `.claude/instructions/`
holds Claude-specialized task documents. Both adapt the matching `.codex/` owners: they omit
Codex specifics, resolve client conflicts in Claude Code's favor, and follow Anthropic's prompting
guidance. The 80-character Markdown line limit in `.codex/AGENTS.md` is intentionally Mekugi-only
and is omitted from `.claude/CLAUDE.md` and `.gemini/AGENTS.md`. Assess redundancy from the instructions actually delivered to each consumer, rather than
assuming the main agent's system prompt also reaches its subagents. A change to a shared rule in a
`.codex/` owner needs a matching review of its Claude counterpart.

## Layers and loading

| Layer | Delivery and readers |
| --- | --- |
| Codex base instructions | Codex/Mekugi uses the selected model's built-in base instructions; `.codex/config.toml` does not set `model_instructions_file`. Claude does not consume them. |
| Client standing guidance | The harness loads `.codex/AGENTS.md` or `.claude/CLAUDE.md` for main and custom subagents, independently of conversation-history inheritance. Claude's documented built-in Explore/Plan exception is described in its delegation and instruction-authoring guidance. |
| Repository guidance | `.agents/memories/dotfiles/README.md` and its sibling maps route home-configuration maintenance on demand (via `INDEX.md` / `dotfiles.md`), keeping `$HOME` free of ancestor `AGENTS.md`/`CLAUDE.md` files so projects below home keep identical loaded context. `claudeMdExcludes` in `.claude/settings.json` still excludes other clients' instruction files and worktree copies of `.claude/CLAUDE.md`. |
| Task documents | Session-start hooks deliver `MAIN.md` to main and `SUBAGENT.md` to subagents in Codex and Claude; the client standing files carry no routing line for them. Any agent, including a subagent coordinating children, reads `DELEGATION.md` before delegation or coordination; Claude reads its adapted copy. Mekugi agents of either provider read `.codex/MODEL-ROUTING.md`; Claude Code native dispatch reads `.claude/instructions/MODEL-ROUTING.md`. Any applicable role reads `IMPLEMENTATION.md` or `TESTING.md` when its operation triggers them. Main or an assigned coordinator uses `KANTEI.md` to run Kantei after substantial changes, whether pushing directly or via a PR, and for independent change review. Catalog descriptions own skill applicability. `kantei` owns independent code, bloat, performance, test-quality, approach, and UI review. Other document triggers remain in the client standing file. |
| Native roles and skills | Role configuration supplies the selected role; skill metadata selects an on-demand body. Neither a catalog entry nor a parent's tool read establishes that a child has the body. |

Instruction-authoring guidance owns changes to these layers. The maps describe maintained owners,
generated consumers, and reference evidence; they are not an additional set of workflow rules.

## Paths

- `.agents/memories/dotfiles/README.md`
- `.agents/memories/dotfiles/*.md`
- `.codex/config.toml` (client settings)
- `.codex/AGENTS.md`
- `.agents/memories/workflows/GITHUB.md` (client-neutral; routed via `.agents/memories/INDEX.md`)
- `.agents/memories/workflows/FRONTEND.md` (client-neutral; routed via `.agents/memories/INDEX.md`)
- `.agents/instructions/MAIN.md` (client-neutral)
- `.codex/DELEGATION.md`
- `.codex/MODEL-ROUTING.md`
- `.codex/SUBAGENT.md`
- `.agents/memories/workflows/IMPLEMENTATION.md` (client-neutral; routed via `.agents/memories/INDEX.md`)
- `.codex/GPT-GUARDRAILS.md` (GPT-only planning, design, and verification
  guardrails; skipped on non-GPT models even in Codex/Mekugi sessions)
- `.agents/instructions/TASK-FILE.md` (client-neutral)
- `.agents/memories/workflows/KANTEI.md` (client-neutral; routed via `.agents/memories/INDEX.md`)
- `.agents/memories/workflows/TESTING.md` (client-neutral; routed via `.agents/memories/INDEX.md`)
- `.agents/memories/workflows/XERJ.md` (client-neutral; routed via `.agents/memories/INDEX.md`)
- `.agents/memories/workflows/KAGAMI.md` (client-neutral; routed via `.agents/memories/INDEX.md`)
- `.agents/memories/workflows/SANDBOX.md` (client-neutral; routed via `.agents/memories/INDEX.md`)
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
only the main agent to `.agents/instructions/MAIN.md` and to `.agents/instructions/TASK-FILE.md` for multi-step project work.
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
