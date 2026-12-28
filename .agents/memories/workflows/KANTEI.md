# Kantei review

Main or an explicitly assigned coordinator runs Kantei after focused
validation of substantial changes, even when no question remains open.
Review the completed change before pushing it directly or publishing a PR
update. For smaller changes, run Kantei when the user requests a change
review or an unresolved question warrants independent review.

## Review execution

Compare the intended commits: for a direct push, use the upstream tip
before the push as the base; for a PR, use its target branch. For example,
when the base is `origin/main` and the completed change is at `HEAD`:

```sh
kantei run --base origin/main --head HEAD --format markdown
```

- Pass `--patch <path|->` to review a unified diff file or piped stdin (such as Mekugi
  `mchanges`) without requiring a full commit; conflicts with `--staged`/`--working-tree`.
  When `--base` is omitted and forward apply onto `HEAD` fails on a dirty working tree,
  `kantei` reverse-applies the patch onto an ephemeral working-tree snapshot
  (`PATCH_BASE..WORKTREE`).
- Pass `--pr-context <path>` when feature intent or PR scope matters.
  Lead with the user or agent task and its expected result, then any
  non-goals, intentional removals, and stacked-PR boundaries.
- Pass `--decision-log <path>` across multi-round PR updates to prevent round-to-round
  contradictions and enable the spiral circuit breaker.
- For large bulk removals or sweeping ranges, check the file count and split
  the review or propose narrower scope to stay within `MAX_SHARDS`. Report
  uncovered scope as unreviewed; get explicit approval to waive required review.
- Keep default `--verify-repro auto` for change review (use `--verify-repro never` only for a
  quick local sanity pass).
- `kantei` embeds `kagami` in memory on pinned git refs without touching the working tree or
  writing `.kagami/`; pass repeatable `--scip <path>` when SCIP indices are available (or
  configure `[kagami]` in `.kantei.toml`).
- For provider settings or preflight/auth failures see **Backend setup**.
- Do not enable or inherit automatic fallback without explicit permission.
  Report any enabled fallback before running.
- Repository `.kantei.toml` sections run automatically when applicable: `[ui]` runs Stage 0
  browser checks on UI changes and fails fast on missing prerequisites (pass `--skip-browser`
  only to bypass on a headless environment); `[togi]` checks the head and the base without a
  browser and lists only new visual defects under `ui_findings` (see `TOGI.md`); `[[static_gates.checks]]` runs in an isolated
  `./.worktrees` worktree locally or container in CI (`--sandbox auto|worktree|container`; pass
  `--no-static-gates` only when those checks already ran for the same commit). Approach
  Challenger runs when diff heuristics trigger; override with `--approach` or `--no-approach`.
- `kantei` replaces the retired native `review-correctness`, `review-simplify`, and
  `ui-reviewer` subagent roles. Do not spawn ad-hoc adversarial reviewer subagents unless `kantei`
  is unavailable or the user explicitly requests one.

## Findings

- **Verdicts & exit codes:** `0` = `clean`, `1` = `blocking` or `circuit_breaker`, `2` =
  config/preflight error, `3` = `incomplete` or runtime error (fail-closed: treat `incomplete`
  as unreviewed, not clean).
- **Failed or incomplete runs:** Immediately report the backend, reason,
  intended revision, and what is blocked. Do not retry, switch backends,
  schedule another attempt, or waive the review without explicit permission
  for that action. Stop only the blocked step and continue independent
  authorized work. Record an authorized skip as skipped, not passed. This
  applies to review execution failures, not findings from a completed review.
- **Blocking findings (`blocking_findings`):** Fix established in-scope defects at their owners,
  preferring boundary enforcement or narrowing flawed mechanisms over adding defensive guards.
- **Advisory channels (`perf_findings`, `test_quality_findings`, `bloat_candidates`,
  `approach_findings`, `ui_findings`, `doc_and_wording_findings`):** Act on high-signal hot-path
  inefficiencies, tautological/change-detector/brittle/redundant/slow tests, dead/duplicate code,
  real UI breakage, and doc/reference drift; ignore low-value nits that add complexity.
- **Loop cap:** Reuse unchanged validation evidence. After a second correction round still raises
  issues, if `circuit_breaker` triggers, or when the user asks for speed, stop requesting further
  review, finish the fixes, and report remaining limits.

## Backend setup

- Select `--backend <openai|claude>`. Both `openai` (default) and `claude`
  use the configured model, effort and tier. Check
  `kantei run --help` for version-specific defaults. For Claude use
  `default` or `fast`, not `flex`; pass `--claude-bin` if needed.
  Pass `-p`/`--profile <name>` (or set `[inference].profile` in `.kantei.toml`) to load
  harness-style provider/model/auth settings from `${CODEX_HOME:-~/.codex}/<profile>.config.toml`
  and `${CLAUDE_CONFIG_DIR:-~/.claude}/<profile>.settings.json` (custom OpenAI providers
  default to `service_tier = "default"`). Override per stage with `--model`,
  `--falsifier-model`, `--auditor-model`, `--thinking-effort`, or
  `--service-tier <fast|default|flex>`. For preflight or auth failures run
  `kantei doctor [-p <name>] [--backend <openai|claude>]`.
