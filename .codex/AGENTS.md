# Codex / Mekugi Harness Adapter

Universal standing rules (`.agents/memories/CORE.md`), shared workflow routing,
and the matched repo memory are injected on SessionStart from
`$HOME/.agents/memories/`.

- Keep Markdown lines in user-facing responses and files under 80 rendered
  characters; count link labels, not destinations. Agent-to-agent messages are
  exempt.
- When relaying my correction across agents, quote my words and mark your
  additions as proposals.

### In $HOME/.codex

- `INSTRUCTION-AUTHORING.md`: authoring/auditing instructions and their
  consumers.
- `DELEGATION.md`: any agent before delegating or coordinating agents.
  - `MODEL-ROUTING.md`: before delegation.
### Task tracking

- `$HOME/.agents/memories/workflows/CENTRAL.md`: main, before starting
  multi-step project work, continuing/resuming a session, or handling
  delegated/long-horizon tasks. Skip single-step edits, lookups, and answers.
