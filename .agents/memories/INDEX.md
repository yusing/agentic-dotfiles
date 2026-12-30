# Shared Task Memories & Workflow Index

All agents: follow applicable routes before work. Injected counts as read.
Topic memories: hard limits, gotchas and topology only. No changelogs,
PR recaps, session IDs or wiki content.

## Workflows (in `$HOME/.agents/memories/workflows/`)

- `CENTRAL.md`: with Central configured, main for multi-step/long work,
  continuation or proof; anyone for delegation, relay, handoff or
  actionable events.
  Otherwise skip single-step edits, pure lookups and direct answers.
- `IMPLEMENTATION.md`: design, change or inspect code/ops; Mise releases.
  Skip lookup, diagnosis, settled support tests and mechanical wording.
- `TESTING.md`: before choosing validation, writing tests/fixtures or CI.
- `GITHUB.md`: GitHub CI monitoring, PRs and GitHub text.
- `FRONTEND.md`: build, restyle or review web UI.
- `TOGI.md`: after changing web UI, before sharing or committing it.
- `KANTEI.md`: before any run. Main/coordinator must run Kantei for
  substantial changes and independent reviews. Use `--verify-repro never`,
  `--no-static-gates` and `--skip-browser` unless I request execution.
- `KAGAMI.md`: before Kagami, shared symbol, cross-language or Markdown
  heading changes/removals, nontrivial helpers and cleanup after removals
  or restructuring.
- `XERJ.md`: Git code/symbol/reference discovery or XERJ.
  Use `rg` for exact strings, regex, exhaustive or hidden searches.
- `SANDBOX.md`: `SBX`, `SBX KEEP` or `sbx-wt`. Edit locally. Automatic sync,
  remote builds and commit hooks, local signing and Kantei.
