# Antigravity CLI Harness Adapter

Use `~/.agents/memories/CORE.md` and `~/.agents/memories/INDEX.md`.
Read only what's missing from context.

- If you are the main agent for this conversation, read `~/.agents/instructions/MAIN.md` at
  startup. Do not load it when carrying out a delegated task.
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
