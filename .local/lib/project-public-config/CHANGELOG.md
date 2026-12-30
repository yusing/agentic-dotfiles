# Changelog

## 1.4.23

Publish the unified environment watcher and its resource sampler.

## 1.4.22

Include the source and changelog for the global Git history guard.

## 1.4.21

Omit private Central hooks and their empty matcher groups from Codex,
Claude and Antigravity while keeping adjacent public commands.

## 1.4.20

Publish the Linux review image and wrapper templates used by setup.

## 1.4.19

Include the reference transaction hook that discards stale local trust.

## 1.4.18

Publish the `main_branch_watch` hook required by `compile-agent-tools`.

## 1.4.17

Include the `ui-sketch` shared skill in the public projection.

## 1.4.16

Publish the tmp storage warning hook required by compile-agent-tools.

## 1.4.15

Publish the `sbx-wt` helper and its changelog.

## 1.4.14

Publish the renamed `baseline_gate` hook and its changelog.

## 1.4.13

Include the `TOGI.md` workflow in the public projection.

## 1.4.12

Remove the retired GPT workflow guardrails from the public projection.

## 1.4.11

Drop the retired `commit` shared skill from the public projection after
folding compact commit guidance into `.agents/memories/CORE.md`.

## 1.4.10

Drop the retired `TASK-FILE.md` instruction, `ledger_stop_gate` hook,
`agent-work-watch` helper, and Herdr `work-board` special-case after cutting
task ledgers over to Central.

## 1.4.9

Include the Rust cache collection service and timer used by Linux setup.

## 1.4.8

Include the `workflow-optimize` shared skill in the public projection.

## 1.4.7

Drop the retired `cargo-sccache` wrapper and watchdog from the public projection.

## 1.4.6

Project universal standing guidance (`.agents/memories/CORE.md`) and shared
workflow instructions (`.agents/memories/workflows/*.md`) instead of
`.codex/*.md` and `.claude/instructions/*.md` symlinks.

## 1.4.5

Include `.local/lib/disk-clean/apple-container.ts` in the public projection and
validate that relative TypeScript imports in projected `.ts` files resolve
within the projected tree.

## 1.4.4

Include `.codex/hooks/kagami_gate.ts` and `.codex/hooks/kagami_gate.changelog.md`
in the public projection.

## 1.4.3

Add a read-only `--fingerprint` of the resolved output under the current
projection policy, excluding the source commit identity. Historical missing
documentation references do not prevent comparison; normal projection,
disclosure and symlink validation remain strict.

## 1.4.2

Drop `.config/kaku/kaku.lua` and the `/.config/kaku/` shell-filter token from
the public projection after removing Kaku support.

## 1.4.1

Read all projected blobs through one `git cat-file --batch` process instead of
one Git process per file. Output is unchanged.

## 1.4.0

Stop publishing Grok and Devin CLI configuration, hooks, instructions, roles,
the Devin todo sync hook, and the Grok hook-port context map, which were removed
with Grok and Devin support. Drop the Grok and Devin config filters and the
Zed `grok-build` agent server from the projection.

## 1.3.68

Drop `.config/hunk/config.toml` from the projected public configuration files.

## 1.3.67

Project the `hc` skill for cross-session and cross-harness Herdr terminal
orchestration.

## 1.3.66

Project the `repo-init` skill and remove stale `deliver-vertical-slice` and
`new-project` entries from `PROJECTED_SKILL_NAMES`.

## 1.3.65

Project the renamed agent tools maintenance sources. Keep the Plane skill and
its release review baseline private.

## 1.3.64

Publish the Plane mod's build inputs, the work board watcher, and the Codex and
Claude usage helper. Keep the Plane CLI and machine-local data out of the
projection, and leave the tracked Herdr tree unchanged.

## 1.3.63

Keep only the portable home entry in the published Gemini trusted workspaces.
Leave the source settings and other projected preferences unchanged.

## 1.3.62

Project the tracked Herdr app configuration and mods verbatim, including
vendored 2code. Validate text without redacting or reformatting the files.

## 1.3.61

Publish the user-invoked `zoom-out` skill.

## 1.3.60

Publish the sccache watchdog source alongside its wrapper.

## 1.3.59

Publish the new `docker-cache.ts` and `scratch-cache.ts` modules used by `disk-clean`.

## 1.3.58

Publish the `gh-pr-watch` helper source and changelog alongside the GitHub PR
monitoring guidance.

## 1.3.57

Publish Codex-only `.codex/GPT-GUARDRAILS.md` decoupled from the shared
implementation and testing instructions, and symlink `.claude/instructions/KANTEI.md`.

## 1.3.56

Retire the handoff skill, its instruction filename exemption, and the
custom Codex compaction prompt setting from the public configuration.

## 1.3.55

Publish `claude-wrapper`, its changelog, and Fish `claude` completion in place
of the retired `claude-config-helper`, `claude-use`, and `claude-config-edit`.

## 1.3.54

Publish Antigravity's native custom agent profiles again.

## 1.3.53

Publish the Kantei review instructions under the new `KANTEI.md` name.

## 1.3.52

Publish Antigravity's dedicated role instructions in place of custom agent
profiles.

## 1.3.51

Publish the shared Kagami static-analysis instructions (`.codex/KAGAMI.md` and
its Claude symlink).

## 1.3.50

Publish the Codex registration for the local read-only XERJ MCP endpoint and
the shared codebase navigation instructions.

## 1.3.49

Publish the XERJ session hook and its build inputs.

## 1.3.48

Stop publishing the retired `graphify_update` hook and `graphify-report` helper.

## 1.3.47

Publish the agent port generator's locked TOML parser build inputs.

## 1.3.46

Publish safe agent and development configurations: Devin CLI instructions, roles,
and filtered config (omitting `devin.org_id` and `Exec(plane)`); Antigravity
instructions, roles, hooks, and CLI settings; Grok `background_hook.sh`;
`find-skills`; Cargo/sccache/worktree caching wrappers and config; Go linter and
`gopls` config; `.gitattributes`, `git-home-filter.ts`, `.githooks/post-merge`,
`claude-config-helper`, `svn-merge.changelog.md`, and Fish dev helpers and
completions.

## 1.3.45

Publish `devin_work_sync` hook source and changelog.

## 1.3.44

Publish `capture_result_gate`, `graphify_update`, and `ledger_stop_gate` hook
sources and changelogs referenced by `.codex/hooks.json` and
`.claude/settings.json`.

## 1.3.43

Publish `.zshenv` and `.zprofile` alongside `.zshrc` and `.bash_profile`.

## 1.3.42

Stop publishing the retired Codex base instruction override and
`model_instructions_file`.

## 1.3.41

Stop publishing Herdr TUI configuration, the status helper, and the
TUI-specific agent session skill.

## 1.3.40

Project the consolidated agent port generator and its changelog.

## 1.3.39

Publish the Linux safety utilities shared by the two standalone cleanup helpers.

## 1.3.38

Publish the standalone Graphify report producer, its workspace-exclusion policy,
and its changelog, not its binary.

## 1.3.37

Publish the shared refactoring guidance for Codex and its Claude symlink.

## 1.3.36

Publish the shared task-file guidance for Codex and its Claude symlink.

## 1.3.35

Publish the shared disk-clean helper sources and usage contract required by the
Fish and Zsh entry points.

## 1.3.34

Publish the curated local Rust reliability skill and its conditional selection.

## 1.3.33

Publish missing Codex and Claude routing/frontend instruction owners and the README-linked WezTerm configuration. Validate public instruction routes, README links, and symlink targets; add read-only revision and index check modes for pre-commit, including reference-regression checks for unrelated commits.

## 1.3.32

Publish the compiled AI usage helper sources required by the Herdr status entry point.

## 1.3.31

Exclude the private intent-resolution skill from public registry entries as well as skill bodies.

## 1.3.30

Remove the retired skeleton, final-review, and JavaScript/TypeScript practice skills
from the public projection; their retained guidance lives with delivery and implementation.
Publish the maintained Context7 documentation-lookup skill.

## 1.3.29

Remove the retired user-experience skill from the public projection.

## 1.3.28

Remove the retired generated-file edit guard source and changelog from the public
projection.

## 1.3.27

Publish Codex TUI preset sections in the filtered configuration.

## 1.3.26

Publish the skills maintenance worker and its bundled repair prompt, keeping the
local activity log and machine-specific executable outside the projection.

## 1.3.25

Publish the Codex and Claude finishing guidance used by implementation and review agents,
replacing their separate review documents.

## 1.3.24

Exclude the private Plane skill, its former plane-body-editing name, and their
registry entries from public projection.

## 1.3.23

Publish the Codex delegation task document used by main and coordinating subagents.

## 1.3.22

Publish the git-diffstat source used by the Git statistics aliases.

## 1.3.21

Publish the Plane body-editing skill for cached JavaScript and local-file patches.

## 1.3.20

Publish the user-invoked instruction-audit skill for evidence-backed instruction reviews.

## 1.3.19

Publish scc-prod sources for standalone production-oriented source counts.

## 1.3.18

Stop publishing the batch-agent-sessions skill and helper, replaced by Mekugi native orchestration.

## 1.3.17

Keep the Linuxbrew prefix `/home/linuxbrew` when replacing private home paths.
That prefix is shared, and the published rewrite-home-paths changelog documents
the exception.

## 1.3.16

Stop publishing the retired grok-explore helper.

## 1.3.15

Stop publishing the retired SSH image-pull helper sources.

## 1.3.14

Publish the `svn-merge` shell helper. The script is the maintained source, so the
projection includes it with the other published local tools.

## 1.3.13

Synchronize a destination where a generated directory becomes a file or a generated file
becomes a directory: stale outputs occupying those paths no longer count as unowned, and they
are removed before new outputs are installed.

## 1.3.12

Publish `.codex/DOCS.md` and `.codex/TESTING.md`, which the README and the shared routing list
already point to.

## 1.3.11

Publish the Codex and Claude `REVIEW.md` task documents, which now own the post-change review
policy previously kept in `MAIN.md`.

## 1.3.10

Publish the Claude-specialized task documents under `.claude/instructions/`, which
`.claude/CLAUDE.md` now points to in place of importing `.codex/AGENTS.md`.
Publish Grok's shared-guidance rule symlink and its `[compat.claude]` settings, which keep
Grok from also loading the Claude instruction files.

## 1.3.9

Include the local Oh My Posh theme used by Fish and Zsh.
Publish the shared daily theme updater source and changelog.

## 1.3.8

Stop publishing the removed writing-for-agents skill path; its guidance now lives in the
instruction- and skill-authoring task documents.

## 1.3.7

Publish the tmp_clean helper's source and changelog alongside its build registration
and usage documentation, keeping the compiled binary out of the projection.

## 1.3.6

Publish the compiled batch-session lifecycle helper's source and changelog with its skill.

## 1.3.5

Publish authoring-skill under its renamed path in place of create-skill.

## 1.3.4

Restore the public file list: publish skill-authoring guidance, the batch-agent-sessions,
commit, create-skill, and new-agent-session skills, and changelogs for published hooks
and shell launchers. Remove retired tracked completion and read-codex-session paths.

## 1.3.3

Publish the source-bound terminal paste implementation instead of the retired X selection and dependency lock.

## 1.3.2

Publish SSH image-pull sources and locked build inputs instead of retired push helpers, watcher sources, and service units.

## 1.3.1

Include the Go quality hook source and changelog alongside its published hook
registration and compilation inputs.

## 1.3.0

Include the image-paste helpers the projected `setup.sh` already drives: `clip-push`,
`clip-recv`, the `clip-watch` macOS watcher, their changelogs, and the three
`clip-*.service` user units. Before this, `configure_image_paste` ran in the public
projection against helpers and units that were not published with it.

Replace Tailscale CGNAT addresses (100.64.0.1/10) with the `100.64.0.1` placeholder,
since `clip-push`'s default target names one of the author's own hosts. Also treat
`.service` as text, so the units are rewritten and validated rather than copied as
opaque bytes.

## 1.2.8

Include the Mise lock sidecars that hold Python tool dependency graphs, so the
public lock installs with matching digests.

## 1.2.7

Include the login Bash profile so the public projection retains the Mise shim
PATH setup used by Codex commands.

## 1.2.6

Keep public Codex settings when the source uses quoted TOML keys and dotted
quoted table names.

## 1.2.5

Include the Kilo agent-port context, renderer source, changelog, and generated
global agent profiles. Keep the compiled Kilo helper binary out of the projection.

## 1.2.4

Include the shared instruction-authoring task document and remove the redundant root context
and its route.

## 1.2.3

Match complete private IPv4 addresses without rejecting SNMP object identifiers
in skill examples. Continue rejecting addresses followed by ports or punctuation.

## 1.2.2

Remove the retired Go-guidelines hook from the public projection.

## 1.2.1

Include the conditional collaboration and GitHub text guidance referenced by shared instructions.

## 1.2.0

Project explicitly marked local-only Markdown blocks instead of rewriting context prose.
Reject malformed blocks before destination writes and keep disclosure checks unchanged.
Include session-start context source and the Claude-role renderer's source and changelog
instead of its machine-specific binary.

## 1.1.18

Remove the retired route-execution skill from the public projection.

## 1.1.17

Remove the retired assess-change-impact skill from the public projection.

## 1.1.16

Include the dedicated instruction-authoring context and route public instruction audits to it.

## 1.1.15

Remove the retired small-task document from the projection allowlist.

## 1.1.14

Include the incremental helper compiler source needed by the setup compile bootstrap.

## 1.1.13

Project the renamed `route-execution` skill from the managed skill store.

## 1.1.12

Project only maintained hook sources.

## 1.1.11

Project only Kaku’s maintained Lua configuration, keeping session and private settings excluded. Treat the Kaku config as text for home-path normalization and disclosure checks.

## 1.1.10

Claim unowned destination files that already match the projection instead of refusing them.

## 1.1.9

Include the home-path rewrite helper source and locked parser dependencies required by setup.

## 1.1.8

Remove the complete private Go-proxy selection function from projected setup scripts.

## 1.1.7

Omit the README’s Managing packages section, including nested subsections, from the public projection.

## 1.1.6

Include the setup package configuration and installer changelog in the public projection.

## 1.1.5

Stop treating `pi-orc` as a private shell-line token.

## 1.1.4

Strip private shell lines from `setup.sh`, including GOPROXY and `.pve` hosts.

## 1.1.3

Project `scriptc-compiler` from `.skills-mgr/skills/`.

## 1.1.2

Project `orchestrated-workflow` from `.skills-mgr/skills/` rather than `.codex/skills/`.

## 1.1.1

Project `.codex/hooks/lib/flock.ffi.json` with the lock helper.

## 1.1.0

Project the compiled-TypeScript hook sources, shared hook libraries,
`CONTEXT-HELPER-HOOKS.md`, and `compile-agent-tools`. Drop retired Python hook
paths from the public projection. The runnable form is a `bun build --compile`
binary; source lives at `.local/lib/project-public-config/project-public-config.ts`.

## 1.0.0

Initial versioned public-configuration projector.
