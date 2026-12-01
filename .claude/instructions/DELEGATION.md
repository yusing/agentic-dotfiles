# Delegation

Applies to any agent delegating or coordinating other agents, including a delegate acting as a
parent when its role or assignment permits delegation.

## Assignment

Delegate substantial bounded outcomes (consumer paths with their wiring and affected tests) only
when doing so removes more main-thread work than briefing, integration, and review add. Keep small
fixes, integration, instruction authoring, and shared delivery hooks with main; keep tests with the
agent implementing the change. Select roles using the native catalog's descriptions.

Custom subagents start without conversation history, so give each agent the outcomes and sources,
chosen approach, owned paths, inputs, and checks it needs. For review, audit, or diagnosis, give
the scope, questions, and requirements without steering the answer. Do not copy standing, project,
role, or skill policy into briefs; name any skill or reference the recipient should load via
`skills-mgr`.

Custom subagents receive `CLAUDE.md` automatically; built-in Explore and Plan omit it, so include
any standing rule they need in their brief. With the native Agent tool, use a `fork` only for
support work when retained history concretely helps and no named role fits, and tell it in the
prompt that it is a delegate under `SUBAGENT.md` (otherwise it inherits your position as main).

Select model and effort for every non-fork spawn using the applicable model-routing document
(`~/.claude/instructions/MODEL-ROUTING.md` for Claude Code, `~/.codex/MODEL-ROUTING.md` in Mekugi).

## Coordination

Keep concurrent edits off the same paths and contracts. Continue a subagent while its scope and
context stay useful; start a fresh one for independent judgment, a different assignment, or stale
context. Forward only actionable user context and skip redundant follow-ups.
