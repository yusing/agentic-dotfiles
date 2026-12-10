# Task file

Main keeps a task file for the project task that loaded this document, at
`${XDG_STATE_HOME:-$HOME/.local/state}/agent-work/<client>-<session>.json`:

- Codex: `codex-$CODEX_SESSION_ID.json`.
- Claude: `claude-$CLAUDE_CODE_SESSION_ID.json`.
- Antigravity CLI: `agy-<conversationId>.json`, using the Antigravity
  `conversationId` supplied by the SessionStart hook.

A later unrelated task in the same session adds `-2`, `-3`, and so on before
`.json`.

## Schema

The file is a JSON object
`{"title": "...", "cwd": "...", "status": "...", "note": "...", "constraints": [], "resume": [], "lines": []}`
with no other fields:

- `cwd`: the task's absolute directory.
- `note`: one sentence stating the immediate next action while `active` or
  `pending`, the concrete blocker or question and recommendation while
  `blocked`, or the delivered end state when `done`.
- `constraints` (optional array of strings; omit when empty): durable,
  user-set task-wide requirements, explicit exclusions, red lines, and settled
  approvals or refusals that apply across lines (for example, `"User: commit
  locally, no push"`). Preserve verbatim until the user overrides them.
- `resume` (optional array of strings; omit when empty): live handoff state a
  later context cannot recover from `lines` or Git, such as worktree/branch
  paths, unpublished commits, decision or report artifact paths, or live
  external processes and CI runs. Distinguish settled user decisions from
  unconfirmed drafts or open hypotheses. Replace or prune resolved items, and
  omit `resume` once `done` with no remaining handoff state.
- `lines`: array of entries
  `{"id": "L1", "outcome": "...", "source": "...", "status": "pending", "evidence": "..."}`
  with no other fields, listed in delivery order.

Never record transient host conditions or tactical workarounds (high CPU/load,
OOM, `-j N` or CPU caps, `CARGO_INCREMENTAL`, retries, incidental shell flags)
as standing constraints, and never escalate a one-off interruption, command
refusal, or host symptom into a task-wide requirement. If a temporary
constraint or one-turn shortcut (such as skipping tests during a read-only
review) is still active right now, put it in `resume` with its narrow scope
and expiry condition (`only while ...; recheck before reusing`), not in
standing `constraints` carried into a later implementation task. Omit dead
session-only handles/IDs and chronological history anywhere in the file.

Each line is one observable outcome. In `source`, quote the binding user
phrase(s) or constraint(s), or cite the durable project document or tracker
item plus any verbatim user delta or correction; preserve earlier verbatim
constraints across rewrites instead of replacing them with summaries or
placeholders like `"user request"`. Split distinct user-specified modes or
entry points into separate lines so an unsatisfied mode stays `blocked` rather
than folded into `done`.

Line statuses are `pending`, `active`, `blocked`, and `done`: new and queued
lines start `pending`; at most one line may be `active` at a time (main's
current focus); finish, block, or return it to `pending` before activating the
next. Independently delegated items stay `pending` (with their worktree or
branch noted in `resume`) until main integrates and verifies them. `evidence`
is required once a line is `done` or `blocked`: the check or observation that
proved the outcome, or the reason it stopped.

## Lifecycle, resets, and completion

Main writes the file; delegates report to main. Update it at state transitions
(new or corrected user requirements or approvals, activating, finishing, or
blocking a line, and before stopping), not only at task end.

After a context reset or compaction, read `<client>-<session>*.json` (the
unfinished numbered file if `-2`/`-3` exist) before acting if hooks did not
inject it. Treat the ledger as authoritative over any compaction summary,
continue the `active` (or next `pending`) line, and verify external state
before assuming a process is still running.

A session continuing an earlier task adopts that task's file: copy it to this
session's path, keep its lines, order, statuses, and `constraints` (changing a
status only on new evidence; a line without a status returns as `pending`), and
prune expired `resume` items. Keep task state here rather than starting a
second log. When the user requests a decision artifact, update its affected
entry as each decision changes, track remaining work here, and point to the
artifact instead of copying its decisions. When a tracker item governs the
task, each of its open outcomes has a line.

Mark top-level `status` `done` only when no line is `pending` or `active`, and
move it off `active` once all lines are settled. Mark the task `blocked` with
the concrete blocker when it cannot proceed; for a needed user decision, put
the question and recommendation in `note` and ask the user. Record canceled or
superseded work as `blocked` with the stopped reason as `evidence`, not as
`done`; delete task files only when authorized.
