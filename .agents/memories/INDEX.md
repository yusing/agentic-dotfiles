# Task Memories & Workflow Index

Shared routes for ChatGPT/Dot, Gemini, Mekugi/Codex, Claude, and Antigravity.
Where configured, startup hooks load `INDEX.md`, `CORE.md`, and the
`cwd`-matched topic by default.

Before starting work, main and each subagent check their own context for
`INDEX.md`, `CORE.md`, and applicable project and workflow memories.
Injected content counts as already read. Load only what is missing and
read further dependencies as they become relevant.

Keep topic memories lean: record only hard red lines, non-obvious gotchas,
external topology, and standing rules, never changelogs, PR recaps, or wiki docs.

## Workflows (in `$HOME/.agents/memories/workflows/`)

- `CENTRAL.md`: main, before starting multi-step project work,
  continuing/resuming a session, or recording verifiable proof/handoffs in
  Central (MCP first, `central` CLI fallback; skip single-step edits/lookups).
- `IMPLEMENTATION.md`: choosing, implementing, or inspecting code/operational
  changes (skip for pure lookup, diagnosis, settled support tests, and
  mechanical wording edits).
- `TESTING.md`: load before writing tests or fixtures, or selecting validation
  (git fixture isolation, Cargo serialization, consumer-boundary checks, and
  deleting removed-behavior tests; projects own runner details).
- `GITHUB.md`: monitoring CI or PR findings, preparing GitHub text, or
  opening, reviewing, addressing feedback on, clearing, publishing, or merging
  PRs.
- `FRONTEND.md`: building, restyling, or reviewing a web UI.
- `KANTEI.md`: load before running Kantei after substantial changes (direct
  push or PR) or for requested/question-specific reviews (base/head flags,
  `--pr-context`/`--decision-log`, fail-closed exit code 3, no silent backend
  fallback).
- `KAGAMI.md`: load before running Kagami or changing/removing shared symbols,
  cross-language boundaries, or Markdown headings, adding non-trivial helpers,
  or post-removal cleanup (`blast-radius`/`similar`/`dead`, worktree
  re-rooting, `--path` scoping).
- `XERJ.md`: before searching a Git checkout for symbols, relevant code, or
  references, or before querying XERJ (skip for hidden paths/dotfiles).
- `SANDBOX.md`: when `SBX` or `SBX KEEP` is requested (ephemeral or reusable
  Docker Cloud Sandbox; `sbx` CLI in harnesses, Mekugi MCP in Gemini).
