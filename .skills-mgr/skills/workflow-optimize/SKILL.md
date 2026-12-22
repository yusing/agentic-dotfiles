---
name: workflow-optimize
description: Analyze past agent session transcripts in any project to cut tool roundtrips, token burn, and wall time by turning recurring waste into harness tooling, fast-fail prechecks, and project skills.
disable-model-invocation: true
---

# Workflow optimize

Use when a recurring project workflow (feature porting, migrations, releases, benchmarks, or
multi-step delivery loops) burns too many roundtrips, tokens, or wall-clock minutes. Works across
clients (Claude Code, Codex/Mekugi, Antigravity) and any repository.

## Core model

Every model roundtrip re-reads the active context, so **call count drives both token burn and wall
time**. Optimize in this order:

1. **Eliminate extra runs** (fix harness/script gaps so build, verify, probe, and benchmark happen
   in one pass).
2. **Eliminate serial discovery** (batch independent reads/greps and codify recurring mappings in a
   project skill or reference table).
3. **Eliminate guess-and-retry loops** (capture exact test/SQL/lint expectations in one run instead
   of guessing).
4. **Fail fast on environment blockers** (precheck disk space, auth, env vars, or dirty state before
   slow builds or remote transfers).
5. **Cut context weight** (separate planning from execution across fresh sessions and persist
   expensive survey results).

## Procedure

### 1. Select and measure the right sessions

Choose scope based on what the user supplied:

- **Named session:** if the user gives a session ID (and optional anchor message such as `"go"`),
  analyze that session from the anchor onward.
- **Open project audit (no session named):** do **not** default to the most recent completed
  session. With one inline script (never dump raw JSONL into context), scan recent transcripts for
  the current repo across available client stores (for example, `~/.claude/projects/` and
  `~/.codex/sessions/`, last ~14 days or ~20-30 matching sessions), rank them by **cost** (tool call
  count, total/cache-read tokens, wall time), and deep-analyze the **top 3-5 highest-cost
  sessions**. Skip trivial runs (for example, under ~25 tool calls) unless the project has no
  heavier sessions.

For every analyzed session, compute:

- **Timeline and phases:** split the run into concrete phases (for example: Discovery before first
  edit, Implement/Test/Lint, Verify/E2E, Benchmark/Release, Commit/Cleanup).
- **Per-phase metrics:** API/tool call count, cache-read or total tokens, starting context size,
  and wall-clock duration.
- **Waste inventory:** quantify specific causes with counts and cross-session frequency:
  - Serial greps, repeated file reads, sequential skill loads, or empty/failed lookups.
  - Extra test/lint/build cycles caused by guessed fixtures, mocks, UI states, or style rules.
  - Redundant builds, deploys, or full test/benchmark runs triggered only for an ad-hoc check.
  - Time lost to environment limits (disk space, auth, host connectivity) discovered mid-run.
  - Stale context carried over from an earlier day or unrelated planning phase.

Always report the ranked candidate table (sessions scanned, call/token counts, and which ones were
deeply analyzed) so coverage limits are visible up front.

### 2. Audit live owners before editing

Rank waste items by total calls, tokens, and minutes recoverable across the analyzed sessions.
Inspect the repository's current tooling, scripts, task recipes, and project skills for the top
offenders. Verify every symbol, CLI flag, file path, and doc claim against live code before acting
on transcript notes or handoff summaries:

- Check recent commits so you extend existing patterns rather than duplicating them.
- Confirm whether a reported doc or skill claim is actually wrong in code before changing it.
- Keep unrelated untracked or dirty files untouched.

### 3. Fix high-leverage waste at the right owner

Apply an ROI gate: fix bottlenecks that recur across sessions or dominate a heavy session (tens of
wasted calls or multi-minute redundant runs). Prefer mechanical fixes over prose rules, and prefer
updating existing recipes, harnesses, or skills over adding new ones:

- **Harness and scripts:**
  - Close verification gaps that force a second run (for example: support all request methods in
    parity checks with an ignore-list for volatile fields like timestamps, and add a lightweight
    probe/hook mode that reuses the same build/server startup).
  - Add fast-fail prechecks with clear error messages for recurring host limits (free disk space,
    required env vars, reachable target host).
- **Project workflow skill (only when warranted):**
  - Update an existing project skill or create a new one only for a genuinely recurring workflow
    with repeated discovery/mapping cost across sessions; do **not** create a narrow skill for a
    one-off or low-call task.
  - Codify end-to-end steps, explicit batching rules, a verified lookup table mapping recurring
    source primitives/helpers/test seams to exact codebase owners, one-shot diagnostic flags, and
    known test/runtime gotchas.
- **Doc and skill accuracy:** fix any stale or wrong signatures/claims uncovered during audit.

### 4. Verify empirically

Exercise the changed tooling and docs end-to-end before committing:

- Run both the fast path (for example, probe-only or dry run) and a full workflow pass against the
  real target or test harness.
- Run static checks (`go vet`, `shellcheck`, linters, unit tests) and `skills-mgr check <skill>` for
  any added or edited skill.
- Report unexercised branches explicitly (for example, a disk-space failure branch not triggered on
  a healthy host).

### 5. Commit cleanly and report

- Split commits by logical boundary (harness/script upgrades, fast-fail prechecks, project skill,
  doc/skill fixes, rerun reports).
- Separate **tooling/doc fixes** from **operational habits tooling cannot enforce** (such as writing
  a plan to a task file and starting execution in a fresh session, or saving a ranked target backlog
  so candidate selection is instant).
- When optimizing a real repeatable workflow, end with a short, ready-to-paste prompt for a fresh
  session targeting a real next unit of work and reporting comparable metrics (target and rationale,
  verification results, tool calls before first edit, and total tool calls). Skip the benchmark
  prompt rather than fabricating a synthetic replay when no repeatable delivery loop was targeted.
