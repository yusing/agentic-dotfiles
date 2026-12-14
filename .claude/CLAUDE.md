# Claude Code Harness Adapter

Universal standing rules (`.agents/memories/CORE.md`), shared workflow routing,
and the matched repo memory are injected on SessionStart from `~/.agents/memories/`.

### In ~/.claude/instructions

- `INSTRUCTION-AUTHORING.md`: authoring or auditing instructions, prompts, and their consumers.
- `DELEGATION.md`: any agent, including subagents, before delegating or coordinating agents.
  - In Mekugi, read `~/.codex/MODEL-ROUTING.md` before delegation (shared across Claude/Codex).
  - For Claude Code's native Agent tool, read `MODEL-ROUTING.md` before delegation.
### In ~/.agents/instructions

- `~/.agents/instructions/TASK-FILE.md`: main, before starting project work with several steps or deliverables, or likely
  to outlive the context; also when resuming a task that has a task file. Skip single-step edits,
  lookups, and answers.

## Skills

Skill descriptions own applicability: use enabled skills when matched or invoked, keeping explicit
user requirements mandatory. Settings deny Claude's native `Skill` tool, so `skills-mgr` is the
only route for `--- skills-mgr injected ---` skills; never read placeholder files. Acquire bodies
with `skills-mgr get <skill>`, references with `skills-mgr get <skill>/<path>`, and scripts with
`skills-mgr run <skill>/<script> [args...]` (optional 1-based inclusive `[start:end]` ranges are
only for returning to a section of a body already read whole). Load skills I invoke by name or
`/<skill>` the same way with matching references in the same shell call. When a harness tool says
to load a built-in skill first, use the tool directly without it. If a skill or plugin directs an
external message, name it.
