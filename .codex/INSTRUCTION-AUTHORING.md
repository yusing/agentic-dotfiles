# Instruction authoring

Check effective instructions at their consumers, not just edited files.

## Ownership and boundaries

- Give each rule one owner (standing preferences, main orchestration, delegate delivery, native
  role methods, project facts, or skill-specific methods). Link one way from the routing document
  to its target, never back.
- Skill descriptions own applicability. Keep specific skill names and trigger rules out of standing
  instructions and role prompts so they work without skills. `.agents/memories/workflows/FRONTEND.md` is the exception and may
  own named frontend skill routing.
- Workflows own delegation and readiness gates; native roles own capabilities; `MODEL-ROUTING.md`
  owns model budgets. Preserve client-specific dispatch for fields omitted from role configuration.
- Standards constrain requested work; they must not turn neighboring concerns into added product
  requirements or automatic approval gates.

## Consumer checks

- For reported agent behavior, compare effective instructions and evidence at the failing decision
  first. When behavior persists after a fix, check recent history of every owner composing the
  session's instructions (including the workspace project) and confirm it reached the session
  before moving or strengthening the rule. Remove stale rules at their owner rather than appending
  corrections beside them.
- Trace affected main/delegate paths, pointers, and generated consumers. For renames or removals,
  align paths, references, metadata, selection, tests, and allowlists while keeping historical names
  in records. Regenerate affected consumers from authoritative sources.
- Shared ownership, port mappings, and drift checks do not authorize changes to another client's
  settings. Propagate shared instruction changes to affected consumers that do not already receive
  the owning layer; keep model, effort, and other client-specific changes within the requested
  client, and report excluded drift without changing that consumer.
- Check actual inheritance, fresh/no-history assembly, and client capabilities before assuming
  isolation or redundancy. Static inspection does not prove live reload or better model outcomes;
  report coverage gaps and remaining limitations.
