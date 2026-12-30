# Kantei review

## Review execution

Compare the intended commits: for a direct push, use the upstream tip
before the push as the base; for a PR, use its target branch. For example,
when the base is `origin/main` and the completed change is at `HEAD`:

```sh
kantei run --base origin/main --head HEAD --format markdown \
  --verify-repro never --no-static-gates --skip-browser
```

- Pass `--patch <path|->` to review a unified diff file or piped stdin (such as Mekugi
  `mchanges`) without requiring a full commit; conflicts with `--staged`/`--working-tree`.
  When `--base` is omitted and forward apply onto `HEAD` fails on a dirty working tree,
  `kantei` reverse-applies the patch onto an ephemeral working-tree snapshot
  (`PATCH_BASE..WORKTREE`).
- Pass `--pr-context <path>` when feature intent or PR scope matters.
  Lead with the user or agent task and its expected result, then any
  non-goals, intentional removals, and stacked-PR boundaries.
- Reuse one `--decision-log <path>` and a fixed base for each multi-round
  change. Keep the log and evidence outside the checkout.
- On a follow-up, pass `--evidence <path>` for prior findings verified by
  trusted CI. Pair the same single test and command failing on the prior
  head (or its direct test-only child) and passing on the new head.
  Use clean commits and identical test files. A passing suite alone
  does not count. Keep `--verify-repro never`.
- For large bulk removals or sweeping ranges, check the file count and split
  the review or propose narrower scope to stay within `MAX_SHARDS`. Report
  uncovered scope as unreviewed; get explicit approval to waive required review.
- Use the three execution flags above on every review, including patches
  and retries. They keep Kantei from running test suites, generated
  reproductions, Togi builds and browser checks, even on older versions.
  Keep focused agent validation and CI separate from Kantei.
- Only enable a specific execution stage if I ask for it. Check
  `kantei run --help` for version-specific flags. A request for review
  alone does not authorize running tests through Kantei.
- `kantei` embeds `kagami` in memory on pinned git refs without touching the working tree or
  writing `.kagami/`; pass repeatable `--scip <path>` when SCIP indices are available (or
  configure `[kagami]` in `.kantei.toml`).
- For provider settings or preflight/auth failures see **Backend setup**.
- Do not enable or inherit automatic fallback without explicit permission.
  Report any enabled fallback before running.
- Approach Challenger runs when diff heuristics trigger; override with
  `--approach` or `--no-approach`.
- `kantei` replaces the retired native `review-correctness`, `review-simplify`, and
  `ui-reviewer` subagent roles. Do not spawn ad-hoc adversarial reviewer subagents unless `kantei`
  is unavailable or the user explicitly requests one.

## Findings

- **Verdicts:** `0` = `clean`; `1` = `blocking`, `redesign_required` or
  `circuit_breaker`; `2` = config/preflight error; `3` = `incomplete` or
  runtime error. Treat incomplete reviews as unreviewed, not clean.
- **`redesign_required`:** Review ran, unlike a circuit breaker. Stop
  automatic fixes. Report new blockers, the growth since the last round
  and whether a simpler approach would address the root cause.
- **Failed or incomplete runs:** Immediately report the backend, reason,
  intended revision, and what is blocked. For a transient execution
  failure such as a network timeout or HTTP 503, retry the same review
  once on the same backend. Cancellations, access denials, quota limits
  and circuit breakers are not transient failures. Any other retry,
  backend switch, scheduled attempt or waiver needs explicit permission
  for that action. Continue independent work while review is blocked.
  Record an authorized skip as skipped, not passed. This rule covers
  execution failures, not findings from a completed review.
- An unexecuted test proposal is not a failing test. Check the cited
  code path before acting on an unverified finding.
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
