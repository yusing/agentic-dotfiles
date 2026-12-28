# Antigravity CLI Harness Adapter

Universal standing rules (`.agents/memories/CORE.md`), shared workflow routing,
and the matched repo memory are injected on SessionStart from
`$HOME/.agents/memories/`.

- If you are the main agent for this conversation, read `~/.agents/instructions/MAIN.md` at
  startup. Do not load it when carrying out a delegated task.
- When project work needs tracking, read
  `~/.agents/memories/workflows/CENTRAL.md` before starting and use Central as
  the sole task ledger. Do not use Antigravity CLI's built-in task/todo tool.
- Use project facts and the skills inventory from SessionStart. If missing,
  run `$HOME/.codex/hooks/bin/check_project` and `skills-mgr list` as needed.
  Acquire bodies with `skills-mgr get <skill> [start:end]`, references with
  `skills-mgr get <skill>/<path> [start:end]`, and scripts with
  `skills-mgr run <skill>/<script> [args...]` (ranges are optional, 1-based,
  inclusive). Do not read native skill placeholders.

### In ~/.gemini

- `DELEGATION.md`: before delegating or coordinating subagents.

### In $HOME/.codex

- `INSTRUCTION-AUTHORING.md`: authoring or auditing instructions and their
  consumers.

### In $HOME/.agents/memories/workflows

- `CENTRAL.md`: main only, before starting multi-step project work,
  continuing/resuming a session, or handling delegated/long-horizon tasks. Skip
  single-step edits, lookups, and answers.
