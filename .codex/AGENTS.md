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
- `GPT-GUARDRAILS.md`: GPT-only planning, design, and verification guardrails
  (load with `.agents/memories/workflows/IMPLEMENTATION.md` or
  `.agents/memories/workflows/TESTING.md` on GPT models only; skip on non-GPT
  models even in a Codex/Mekugi session).
### In $HOME/.agents/instructions

- `$HOME/.agents/instructions/TASK-FILE.md`: main, before starting project work with several steps or
  deliverables, or likely to outlive the context; also when resuming a task
  that has a task file. Skip single-step edits, lookups, and answers.
