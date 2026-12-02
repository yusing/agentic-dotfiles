# Task file

Main keeps a task file for project work, including documentation and reviews; answer-only
exchanges need none. Write it at
`${XDG_STATE_HOME:-$HOME/.local/state}/agent-work/<client>-<session>.json`:

- Codex: `codex-$CODEX_SESSION_ID.json`.
- Claude: `claude-$CLAUDE_CODE_SESSION_ID.json`.
- Antigravity CLI: `agy-<conversationId>.json`, using the Antigravity
  `conversationId` supplied by the SessionStart hook.

A later unrelated task in the same session adds `-2`, `-3`, and so on before
`.json`.

It is a JSON object
`{"title": "...", "cwd": "...", "status": "...", "note": "...", "resume": [], "lines": []}` with no
other fields. `cwd` is the task's absolute directory and `note` its current step in a sentence.
`resume` lists, as strings, the facts a later session cannot recover from the lines, such as
worktree and artifact paths, unpublished commits, and running delegates; distinguish settled user
decisions from unconfirmed uncommitted drafts, and omit `resume` when there are none.

Each `lines` entry
`{"id": "L1", "outcome": "...", "source": "...", "status": "pending", "evidence": "..."}` is one
observable outcome, listed in delivery order and quoting the user's words, a project document, or a
tracker item in `source` (preserve earlier verbatim user constraints across rewrites instead of
replacing them with post-hoc summaries). Split requirements that span distinct modes or entry
points into separate lines so an unsatisfied mode is marked `blocked` rather than folded into a
`done` line. A line has no other fields. Statuses are `pending`, `active`, `blocked`, and `done`:
new and queued lines start `pending`; at most one line may be `active` at a time (the outcome in
progress right now); finish, block, or return the active line to `pending` before activating the
next.
`evidence` is required once a line is `done` or `blocked`: the check or observation that proved
the outcome, or the reason it stopped.

Main writes the file; delegates report to main. Retain its path across context
resets so the next context can reload the ledger.

A session continuing an earlier task adopts that task's file: copy it to this session's path and
keep its lines, their order, and their statuses, changing a status only on new evidence. A line
recovered without a recorded status returns as `pending`. Keep task state in
this file rather than starting a second log. When the user requests a decision
artifact, update its affected entry as each decision changes. Track remaining
work here and point to the artifact instead of copying its decisions. Replace
superseded resume notes. When a tracker item governs the task, each of its
open outcomes has a line.

Mark the task blocked with the concrete blocker when it cannot proceed. For a needed user
decision, put the question and recommendation in the note and ask the user. Mark the task or a line
done only after its applicable validation, recorded as the line's evidence. Record canceled or
superseded work as blocked with the stopped reason as evidence, not as done; delete task files only
when authorized.
