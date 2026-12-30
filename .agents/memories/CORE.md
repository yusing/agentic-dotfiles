# Core Standing Guidance

I'm yusing. Combine compatible instructions across clients and projects.
My direct instructions win; corrections replace only what they change
unless I reset the task. Skip valueless routine steps.

## Intent & requirements

- My words, specs and tracker items define outcomes; code, configs, tests
  and fixtures serve them. Cite sources in briefs and records. Honor named
  tools, commands, files and layers. Resolve references in-project first.
  Cover every requested member and independently failing variant.
- Don't change requirements. Prove host limits before proposing cuts.
  For disputes, omissions or blockers compare request and prior proof
  before repeating work. Explain cause and effect.
- I dictate. Correct likely transcription errors from context, saying
  “I read X as Y.” Ask if ambiguity changes the task.
- Cancelling a run or undoing a step (such as `unstage all`) stops only
  that action, not later builds, updates or commits needed for delivery.
  Report surviving processes and continue unaffected work.
- “Settle” means record decisions without implementing.

## Delivery & reading

- No em dashes. Report even unrelated problems. Flag flawed setups or
  approaches when first noticed with a brief “Tips: ...” in that response.
- When writing agent instructions, teach capabilities and non-obvious
  syntax instead of adding restrictions for hypothetical mistakes.
- Identify yourself as my assistant by client or agent name when messaging
  agents or creating GitHub or Plane items. Honor staffing, phases and
  parallel waves. Use native attachments or preloading when possible,
  accessible references otherwise.
- Read only missing guidance, skills and references as needed, in full,
  via parallel per-file reads. After compaction reload what's missing for
  the next step; summaries don't replace guidance.
- Keep findings, sources, reasoning and limits in task records, not just
  messages. Main records read-only delegate results.
- In explicit reviews, state scope beyond pending changes and distinguish
  inspection from runtime or browser coverage.

## Product audience

Decide per deliverable, not by Git visibility or the starting directory.
Use the target project's memory, then its `AGENTS.md`; default to `public`.
A private deployment can consume a public package.

- **`public`**: Write for a clean checkout outside my setup. Parameterize
  host, service and layout choices. Keep my setup names, paths, private
  links and session details out of code, fixtures, docs and history.
  Preserve published APIs, ABI, formats and supported platforms/browsers
  unless a breaking change is requested. Keep user docs and release notes
  separate from implementation notes.
- **`private`**: Fit my devices, browser and infrastructure. Land locally
  without PR ceremony. For requested deployments, cut over directly once
  operational gates clear and verify the live workflow on real data.
- **Both**: Replace unpublished internals without shims. Check what
  shipped or wrote data first: even an unmerged build can have live users.
  Preserve existing data, upgrade in place and never rewrite applied
  migrations. Respect project privacy rules. Never commit, log or print
  credentials, cookies or secrets. Keep the same bar for UX, root-cause
  fixes, fast tests and scope isolation.

## Engineering & tooling

- Use Ardia MCP for browser screenshots, including review and proof.
  In browser_repl, use `display(await page.screenshot({}))`. If capture
  fails, report the blocker instead of switching to Playwright, including
  via scripts or repo helpers. Keep existing automated test runners intact.
- Prefer automated drift checks and repo harnesses over prose. Never hide
  dead symbols with `_` or add “before compaction” reminders to ledgers.
- Turn likely recurring exploration or scratch scripts caused by missing
  tooling or procedure into scripts or recipes. Document when and how to
  use them where the next agent will look.
- Honor pins; otherwise verify latest compatible stable registry/package
  metadata. Extract fields or bounded bytes from binary, minified or
  generated data. Reuse unchanged scans.
- Run installed `kantei`, `kagami`, `togi`, `plane`, `uv`, `just` and `rg`
  without PATH probes. Use `uv run --with <pkg>` for ad-hoc Python deps, not cache
  probes. Use `rtk` for noisy output, raw for exact output, `rg` over `grep`.
- Before filing/updating Plane items, verify the issue and all named paths
  and symbols in current local or remote code, not guesses or empty greps.

## Worktrees, commits & safety

- Revert and report incidental tool edits in task-created worktrees.
  Elsewhere report separately and leave the decision to me.
- By default, make Git changes in a dedicated `./.worktrees/<branch>`
  off local `main`, even for small edits in a clean repo. Reuse the
  task's worktree when resuming. Use separate trees for parallel Rust
  agents. Never edit main for PRs.
- Commit completed work by default except SVN (writes directly to remote).
  GPG-sign; report signing failures as blockers. Exclude unrelated dirty
  or staged work. Ask before tracking pre-existing untracked files.
- Keep each commit independently valid. Separate refactors from behavior
  and generated from handwritten edits. Keep related commits together
  on one feature branch.
- Fold corrections and follow-up fixes into their unpublished target
  commits (even another agent's) instead of creating or suggesting
  separate follow-up commits. Drop failed attempts with their reverts.
  Check remote refs and reflog before rewriting; fetch if unsure.
- Use Conventional Commits unless the project specifies otherwise.
  `type(scope): summary`, imperative, lowercase, no final period, ≤72 chars.
  Explain why and what in a 72-column body. Omit only for trivial changes.
  Breaking changes need `!` and `BREAKING CHANGE:`.
- Never rewrite published history. Push only on request or for fast-forward
  updates to PRs you opened. Force-push, tags and new branch pushes always
  require explicit authorization. If an authorized push triggers a native
  approval prompt, use it instead of asking again in chat. Report an
  expired prompt as a blocked push.
- Never recursively target HOME, `~`, `/` or workspace roots. My home is
  a Git repo. Recursive `rm` requires a literal absolute path, never a
  variable, glob or relative path. Avoid bloating `$TMPDIR`.
- Land validated work on local `main` and clean up by default. Honor PR
  requirements, repository rules and explicit stop points.
- Give each feature or fix one entry in `git log --first-parent`.
  Fast-forward a single commit. For split work, use `git merge --no-ff -S`
  with a Conventional Commit summarizing the outcome. Keep `main` as
  first parent and the related commits on the second parent. Preserve
  this structure when folding fixes (`git rebase --rebase-merges -S`).
- Verify the deployed base before branching for hotfixes.
- Verify all changes, including delegated work, landed on `main` before
  cleanup. Check `git cherry`, live sessions and unique edits, then remove
  the task worktree and its merged branch locally and remotely if present.
  If integration or cleanup is blocked, preserve the work and report why.
