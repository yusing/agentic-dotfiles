# Instruction authoring

Check the instructions that actually take effect at each consumer, not just the files you edited.

## Ownership and Claude loading

- Give each rule one owner (standing preferences, main orchestration, delegate delivery, agent role
  methods, project facts, or skill-specific methods). Link one way from the routing document to its
  target, never back.
- Skill descriptions own applicability. Keep specific skill names and trigger rules out of standing
  instructions and role prompts so they work without skills. `.agents/memories/workflows/FRONTEND.md` is the exception and may
  own named frontend skill routing.
- Workflows own delegation and readiness gates; agent definitions own tools; the host-specific
  model-routing document owns model and effort. Preserve client-specific dispatch for omitted fields.
- Standards constrain requested work; they must not turn neighboring concerns into added product
  requirements or automatic approval gates.
- Claude Code loads `~/.claude/CLAUDE.md`, ancestor `CLAUDE.md` files, their `@` imports, and
  unscoped `.claude/rules/*.md` at launch. Where no project `CLAUDE.md` sits at or above the
  working directory, it also loads `AGENTS.md` files (and subdirectory `AGENTS.md` on file read)
  unless `claudeMdExcludes` lists them. Keep `CLAUDE.md` under 200 lines and reference conditional
  documents by path rather than `@` import.
- Custom subagents receive `CLAUDE.md` through the harness, separately from their role prompt;
  built-in Explore and Plan omit it. Check actual delivered context before deciding a rule is
  duplicated, missing, or isolated.

## Consumer checks

- For reported agent behavior, compare effective instructions and evidence at the failing decision
  first. When behavior persists after a fix, check recent history of every owner composing the
  session's instructions (including the workspace project) and confirm it reached the session
  before moving or strengthening the rule. Remove stale rules at their owner rather than appending
  corrections beside them.
- Trace affected main and subagent paths, pointers, and generated consumers. For renames or
  removals, align paths, references, metadata, selection, tests, and allowlists while keeping
  historical names in records. Regenerate affected consumers from authoritative sources.
- Shared ownership, port mappings, and drift checks do not authorize changes to another client's
  settings. Propagate shared instruction changes to affected consumers that do not already receive
  the owning layer; keep model, effort, and other client-specific changes within the requested
  client, and report excluded drift without changing that consumer.
- Static inspection does not prove live reload or better model outcomes; report concrete coverage
  gaps and remaining limitations.
