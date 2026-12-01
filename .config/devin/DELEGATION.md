# Delegation

Applies to main (and any custom subagent configured with `max-nesting`) when delegating or
coordinating subagents.

## Assignment

Use `run_subagent` (`profile`, `title`, `task`, optional `is_background` and `resume`) and
`read_subagent` to delegate substantial bounded outcomes when doing so saves more work than
briefing, integration, and review add. Keep small fixes, integration, instruction authoring, and
shared delivery hooks with main; keep tests with the agent implementing the change. Select custom
profiles under `~/.config/devin/agents/` by their role descriptions, or `subagent_general` for
write-capable implementation tasks.

Subagents start without conversation history, so give each agent the outcomes and sources, chosen
approach, owned paths, inputs, and checks it needs. For review, audit, or diagnosis, give the
scope, questions, and requirements without steering the answer. Do not copy standing, project,
role, or skill policy into briefs; name any skill or reference the recipient should load via
`skills-mgr`.

`run_subagent` selects a profile rather than a per-call model: custom profiles under
`~/.config/devin/agents/` pin their own `model:` and embed `SUBAGENT.md`, `subagent_general`
inherits the parent's model, and unpinned profiles use `agent.subagent_model` or the default
router.

## Coordination

Keep concurrent edits off the same paths and contracts. Run parallel independent subagents with
`is_background: true` and wait for notifications or `read_subagent` (`block: true`) rather than
polling. Background subagents inherit pre-approved permissions and auto-deny unapproved tools; use
foreground execution (`is_background: false`) for a single blocking subagent or when interactive
approvals are needed (such as write-capable `subagent_general`). Continue a useful subagent with
`run_subagent` (`resume: <agent_id>`), which runs in the foreground and can recover a background
subagent stopped on a denial. Start a fresh subagent for independent judgment, a different
assignment, or stale context.
