# Changelog

## 2.8.3

Run snapshot commit hooks with JIT disabled so the scriptc launcher
can start under cron's memory protections.

## 2.8.2

Run the scriptc version check without JIT so hardened cron can start
the launcher. Keep other maintenance commands unchanged.

## 2.8.1

Use system flock on Linux so cron can lock maintenance runs without JIT.
Keep the native macOS lock and release on exit or crash.

## 2.8.0

Consume foreground skills-mgr refresh diagnostics directly as they arrive and
stream them in the real scheduled Central run. Do not read the refresh cache
log or create a second synthetic failure notification. Requires the foreground
refresh interface in skills-mgr. Prefer the release-managed CLI; until a release
is available, the maintenance leader can configure an absolute foreground-only
runner in `~/.config/skills-mgr/foreground-runner` (or
`SKILLS_MGR_FOREGROUND_BIN`). The released CLI automatically takes precedence.
Remove the override after verifying the released CLI supports the capability.

## 2.7.2

Record skill and tool maintenance entries in Central via `central maintenance`
instead of writing `.skills-mgr/MAINTENANCE.md`.

## 2.7.1

Roll back unsuccessful catalog snapshot refreshes, preserving independent edits and the index.

## 2.7.0

Split `reviewPlane()` failure diagnostics so uncommitted owned paths report the
actual dirty files separately from an uncommitted baseline, and instruct
`planeReviewPrompt` to commit the full regenerated Herdr Plane bundle.

Add automated Plane fork maintenance (`maintainPlaneFork`) when
`~/projects/plane` is present: adopt new stable `makeplane/plane` releases onto
`custom`, push to trigger GHCR CI, wait for `build-custom.yml` to succeed, and
bump/redeploy Plane CE on `Oracle_US` via SSH.

Switch the Mekugi Codex backend to `-p gemini-web` whenever `herdr-ai-usage
codex` detects weekly or 5-hour remaining quota below 20% and the
`gemini-web` profile is configured.

## 2.6.0

Report diagnostics when a maintenance cycle fails
so unresolved `skills-mgr` or upstream maintenance errors do not fail silently.
Parse Rust `skills-mgr` `refresh.log` lines alongside legacy slog lines, treat
unresolved remote refresh errors as cycle failures, and parse multi-line
`skills-mgr sync` errors.

## 2.5.0

Switch the Codex maintenance backend from hardcoded `gpt-6.1-terra` to
`gpt-6.3-astra`. Verify completed Plane compatibility reviews against the
committed baseline and reject incomplete review replies so `dispatchAgent`
falls back cleanly to the next backend.

## 2.4.0

Scope `planeReviewPrompt` to fetch tag diffs via `git` or `gh api` (avoiding
`web__run` on GitHub compare URLs) and filter to API/helper-relevant paths
(`apps/api/plane/api/`, serializers, views, and asset routes). Add an idle
stall watchdog to `runAgent` (default 5m, configurable via
`AGENT_STALL_TIMEOUT_MS`) so silent hangs fail fast and fall back to the
next backend cleanly.

## 2.3.0

Stop committing generated `.agents/skills` and `.claude/skills` placeholders
now that client placeholders are untracked in Git. `skills-mgr sync` still
updates local on-disk placeholders during maintenance cycles.

## 2.2.2

Spawn fewer Git processes per run without changing behavior. One
`git rev-parse` call now reports the repository top level and every
in-progress operation path, and one `git cat-file --batch` call reads the
committed placeholder markers that remote placeholder commits compare against.

## 2.2.1

Accept a `HOME` that reaches the configuration repository through a symlink.
The repository check now compares Git's top level with the resolved `HOME`
instead of refusing to run.

## 2.2.0

Remove the Devin CLI fallback backend and stop scrubbing Devin session
variables. Maintenance falls back from Codex (`mekugi`) to Claude Code with
the `gemini-web` profile only.

## 2.1.0

Track stable `herdr-core` releases (and newer local `hc` installations) to
keep the managed `hc` skill verified and updated without restarting the
running core.

## 2.0.0

Rename the worker to `agent-tools-maintenance` and track stable Plane releases
for compatibility review of the local helper, tests and managed skill.

## 1.7.0

Check npm for stable scriptc releases and dispatch upgrades with matching
compiler-skill updates. Verify the committed pins, installed compiler and
served resources without blocking independent skill maintenance on failure.

## 1.6.0

Add static leader selection (`--leader <host>`) so shared multi-machine
schedules act on one designated host while omitting the flag still runs
locally on demand. Fall back across available maintenance agent backends
in order: Codex (`mekugi`), Claude Code with the `gemini-web` profile
(`~/.claude/gemini-web.settings.json`), and Devin CLI (`devin`), stopping
fallback if a failed run already modified repository state.

## 1.5.0

Take base prompt snapshots from Mekugi's installed model catalog instead
of the standalone Codex cache.

## 1.4.0

Commit per-model base prompt snapshots from the local Codex cache on the
existing hourly schedule. The snapshot step makes no model calls and leaves
local edits and unrelated staged changes alone.

## 1.3.0

Remove update dispatch, version tracking, and placeholder handling for the uninstalled
Graphify skill. Keep remote skills and OpenAI Docs maintenance unchanged.

## 1.2.0

Keep the local Graphify skill in step with its locked graphifyy CLI version.
Dispatch updates and validate their committed baseline and resources.

## 1.1.0

Track the managed OpenAI Docs skill's upstream directory in openai/codex. Dispatch changed
trees to the existing Terra maintenance workflow, preserving local policy and multi-file
adaptations. Require a validated, committed baseline before reporting an update complete;
leave dirty skill owners untouched and continue independent remote maintenance on failure.

## 1.0.0

Check remote skills on the existing skills-mgr cache schedule. Dispatch stale-patch and
missing-upstream repairs to headless gpt-6.1-terra Mekugi agents, with an agent-authored
rolling maintenance log. Commit generated remote placeholder updates separately.
