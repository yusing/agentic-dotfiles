# Finishing

Main or an explicitly assigned coordinator uses this document for independent pre-PR review via
`kantei`. Construction, validation (`TESTING.md`), and documentation (`DOCS.md`) remain with their
existing owners; completion does not require loading this document or reassessing established
results.

## Review execution

Run `kantei` after focused validation and before opening or updating a PR when a change has an
unanswered correctness, security, contract, complexity, performance, or UI question (or when the
user requests a review):

```sh
kantei run --base origin/main --head HEAD --format markdown
```

- Pass `--pr-context <path>` when PR intent, intentional removals, or stacked-PR boundaries
  matter so the Falsifier does not flag intentional scope cutoffs.
- Pass `--decision-log <path>` across multi-round PR updates to prevent round-to-round
  contradictions and enable the spiral circuit breaker.
- Keep default `--verify-repro auto` for pre-PR clearance (use `--verify-repro never` only for a
  quick local sanity pass).
- Defaults to `gpt-6.1-terra` with `--thinking-effort xhigh` and `--service-tier fast`
  (`priority`); override with `--model`, `--falsifier-model`, `--auditor-model`,
  `--thinking-effort`, or `--service-tier <fast|default|flex>` when needed.
- When a repo configures `[ui]` in `.kantei.toml` and UI files changed, Stage 0 browser checks run
  automatically and fail fast if prerequisites are missing; pass `--skip-browser` only when
  explicitly bypassing browser checks on a headless environment.
- `kantei` replaces the retired native `review-correctness`, `review-simplify`, and
  `ui-reviewer` subagent roles. Do not spawn ad-hoc adversarial reviewer subagents unless `kantei`
  is unavailable or the user explicitly requests one.

## Findings

- **Blocking findings (`blocking_findings`):** Fix established in-scope defects at their owners,
  preferring boundary enforcement or narrowing flawed mechanisms over adding defensive guards.
- **Advisory channels (`perf_findings`, `bloat_candidates`, `approach_findings`,
  `ui_findings`, `doc_and_wording_findings`):** Act on high-signal hot-path inefficiencies,
  dead/duplicate code, real UI breakage, and doc drift; ignore low-value nits that add complexity.
- **Loop cap:** Reuse unchanged validation evidence. After a second correction round still raises
  issues, if `circuit_breaker` triggers, or when the user asks for speed, stop requesting further
  review, finish authorized fixes, and report remaining limits.
