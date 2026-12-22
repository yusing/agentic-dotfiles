---
name: writing-readme
description: Load when creating, rewriting, restructuring, or reviewing a README.md for its actual audience and use case (skip for tiny one-line flag or version updates).
---

# Writing README

Write for a reader without session history deciding whether to use, run, or contribute. Preserve
useful explanations and examples rather than chasing brevity.

## Reader and evidence

- Distinguish the reader from the operator (e.g., a human reading about an agent-invoked command):
  name the specific agent, thread, workspace, or account whose state a command uses instead of
  calling everything "your" state.
- Ground changed claims in authoritative source and public interfaces; distinguish available
  behavior from planned work. Narrow edits do not require a repo-wide audit.
- For catch-up updates since a prior commit, separate new capabilities, improvements, fixes, and
  inherited upstream behavior; use that list to select content, not as the README's structure.

## Content and structure

- Lead with purpose, meaningful capabilities, and the first useful action. Present ordinary or
  inherited behavior where needed for use, not as a distinctive feature. Use mode names only for
  supported user-facing alternatives, never internal adapter names.
- Give commands and non-obvious options a concrete use case, affected scope, and expected result
  (a flag table alone is not enough). Keep prerequisites, defaults, limitations, and side effects
  beside the command or claim they qualify, especially before state-changing commands.
- Describe observable behavior and consequences; keep implementation contracts (thresholds, event
  ordering, storage IDs) in technical owners with a link unless they change a reader's choice or
  interpretation.
- Integrate updates into existing sections rather than appending release-note history; update
  affected summaries, examples, and links together and remove superseded claims.
- Place everyday controls, launch, resume, and config in usage sections even when added during
  development; reserve development sections for contributors. Internal changes with no
  reader-visible effect need no README edit.
- Verify changed claims, runnable examples, and moved links against authoritative source (passing
  link checks prove navigation, not accuracy or usability).

## Audience references

Choose by the reader's primary task, not the implementation language or presence of a binary (e.g.,
an interactive TUI workbench is not a CLI utility). Combine only relevant sections for mixed repos;
outlines are options, not mandatory checklists. Inspect linked real READMEs when choosing an
unfamiliar structure.

- [Interactive developer tool, editor, or TUI workbench](references/developer-tool.md), including coding-agent frontends such as Mekugi
- [End-user application](references/application.md), including desktop, web, and mobile apps
- [Infrastructure, server, or service platform](references/infrastructure.md), for operators and teams deploying or connecting to a service
- [Library, SDK, framework, or plugin](references/library.md), for developers integrating a public interface
- [Command utility or automation](references/cli.md), for readers choosing commands, inputs, and outputs
- [Starter, scaffold, or project template](references/starter.md), for readers creating and customizing a new project
- [Dotfiles or reusable configuration](references/configuration.md), for readers adopting or adapting an existing setup
- [Curated resources or examples](references/collection.md)
- [Personal or organization profile](references/profile.md)
