# Changelog

## 2.7.0

Compare destination facts and topic memory on directory changes. Skip
equal output and mark transitions out of a matching topic.

## 2.6.0

Retire `--active-ledger` and local `agent-work` task-file injection in favor of
Central (`central hook-check --event session_start`).

## 2.5.0

Rename `--project-memories` and its `<project_memories_*>` / `<project_memory>`
tags to `--shared-memories` and `<shared_memories_*>` / `<shared_memory>` to
match the shared `~/.agents/memories/` store.

## 2.4.0

Show open and blocked lines on resume. Keep completed work on disk
and share the inline budget across unfinished tasks. For large tasks,
show the active line or next pending outcome and current constraints
when they fit. Point to the file for omitted or unreadable details.

## 2.3.0

Add `--core`, `--index`, and `--topic` selectors plus `--subagent-start` JSON
output to `--project-memories`, and emit separate `injectSteps` per memory block
in `--antigravity`, keeping each hook payload well below Claude Code (10 KB) and
Codex/Mekugi (2,500-token) spill thresholds.

## 2.2.0

Always inject `~/.agents/memories/CORE.md` alongside `INDEX.md` and the
cwd-matched repo memory in `--project-memories` mode (deduplicating `core`
and suppressing identical retained output on `SubagentStart`), and include the
same context in `--antigravity` SessionStart output when `~/.agents/memories/`
exists.

## 2.1.0

Add `--project-memories` to inject `~/.agents/memories/INDEX.md` and the
cwd/repository-matched `~/.agents/memories/<topic>.md` file on root SessionStart
events (skipping fork startups and exiting silently when `~/.agents/memories/` is
absent).

## 2.0.0

Remove the `--devin` context command with Devin CLI support.

## 1.5.0

Add `--active-ledger <client>` to inject unfinished session task files on
`resume`, `clear`, and `compact` SessionStart events, and include any unfinished
`agy-<conversationId>` ledger in Antigravity SessionStart output.

## 1.4.0

Include Antigravity's conversation ID in SessionStart context so main can
name its task file. Keep task-file instructions out of the role-neutral hook.

## 1.3.0

Deliver project facts, the skills inventory, and main-agent guidance through
Devin CLI's `SessionStart` and `PostCompaction` `additionalContext` envelope,
skipping project and skill refresh on `resume`.

## 1.2.0

Deliver project facts and the skills inventory through Antigravity's native
SessionStart context envelope. Keep role guidance out of the shared hook.

## 1.1.1

Decode transcript envelopes with native fields while keeping payloads and
compaction-history entries opaque for their existing validation.

## 1.1.0

Suppress duplicate SubagentStart inventory only when matching hook context is proven
to remain in the child transcript. Preserve delivery for fresh, truncated, changed,
or unverifiable context and retain existing root startup and refresh behavior.
Bound transcript inspection to 256 KiB and preserve compaction replacement semantics.

## 1.0.0

Skip inherited context commands on fork startup using the transcript's initial
session metadata. Keep context refreshes after compaction and clearing, and run
normally when fork metadata is unavailable.
