# Shared Task Memories & Workflow Index

Main and subagents: use the applicable project and workflow guidance.
Injected content counts as read. Load only what's missing.
Keep topic memories to hard limits, gotchas and external topology, not
changelogs, PR recaps, session IDs or wiki content.

## Workflows (in `$HOME/.agents/memories/workflows/`)

- `CENTRAL.md`: main, before multi-step, delegated or long-horizon work,
  session continuation, proof recording or handoff. Skip single-step edits,
  lookups and direct answers.
- `IMPLEMENTATION.md`: choosing, implementing or inspecting code or operational
  changes. Skip pure lookup, diagnosis, settled support tests and mechanical
  wording edits.
- `TESTING.md`: before selecting validation or writing tests or fixtures.
- `GITHUB.md`: CI or PR monitoring, GitHub text and the full PR lifecycle.
- `FRONTEND.md`: building, restyling or reviewing web UI.
- `KANTEI.md`: before running Kantei for substantial changes or independent
  or question-specific reviews.
- `KAGAMI.md`: before running Kagami, changing or removing shared symbols,
  cross-language boundaries or Markdown headings, adding non-trivial helpers,
  or post-removal cleanup.
- `XERJ.md`: before Git checkout searches for symbols, relevant code or
  references, or querying XERJ. Skip hidden paths and dotfiles.
- `SANDBOX.md`: when asked for `SBX` or `SBX KEEP`.
