# Delegation

Applies to any agent delegating or coordinating other agents, including a delegate acting as a
parent when its role or assignment permits delegation.

- Keep instruction authoring, shared delivery hooks, and integration with main; keep tests with the
  agent implementing the change.
- Do not copy standing, project, role, or skill policy into briefs; name any skill or reference the
  recipient should load via `skills-mgr`.
- Custom subagents receive `CLAUDE.md` automatically; built-in Explore and Plan omit it, so include
  any standing rule they need in their brief. With the native Agent tool, use a `fork` only for
  support work when retained history concretely helps and no named role fits, and tell it in the
  prompt that it is a delegate under `SUBAGENT.md` (otherwise it inherits your position as main).
- Select model and effort for every non-fork spawn using the applicable model-routing document
  (`~/.claude/instructions/MODEL-ROUTING.md` for Claude Code, `~/.codex/MODEL-ROUTING.md` in Mekugi).
- Keep concurrent edits off the same paths and contracts.
