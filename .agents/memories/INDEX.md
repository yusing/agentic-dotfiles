# Task Memories & Workflow Index

Single routing table for shared workflow instructions and durable repo-scoped
memories across Gemini, Mekugi/Codex, Claude, and Antigravity. `INDEX.md` and
`CORE.md` are always injected at startup alongside the `cwd`-matched topic
file; read any other file below on demand.

## Workflows (in `$HOME/.agents/memories/workflows/`)

- `IMPLEMENTATION.md`: choosing, implementing, or inspecting code/operational
  changes (skip for pure lookup, diagnosis, settled support tests, and
  mechanical wording edits). On GPT models only, also load
  `$HOME/.codex/GPT-GUARDRAILS.md`.
- `TESTING.md`: writing tests or fixtures, or selecting validation; projects
  own runner details.
- `GITHUB.md`: monitoring CI or PR findings, preparing GitHub text, or
  opening, reviewing, addressing feedback on, clearing, publishing, or merging
  PRs.
- `FRONTEND.md`: building, restyling, or reviewing a web UI.
- `KANTEI.md`: run Kantei after substantial changes, whether pushing directly
  or via a PR; also use it for requested or question-specific change review.
- `KAGAMI.md`: before changing, removing, or assessing impact on shared
  symbols, cross-language boundaries, or Markdown headings; before adding
  non-trivial helpers; and after removing or restructuring code or docs.
- `XERJ.md`: before searching a Git checkout for symbols, relevant code, or
  references, or before querying XERJ (skip for hidden paths/dotfiles).
- `SANDBOX.md`: when `SBX` or `SBX KEEP` is requested (ephemeral or reusable
  Docker Cloud Sandbox; `sbx` CLI in harnesses, Mekugi MCP in Gemini).
