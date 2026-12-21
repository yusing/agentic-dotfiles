# Task file

Main keeps one current snapshot per task. Delegates report to main.
Use `${XDG_STATE_HOME:-$HOME/.local/state}/agent-work/` and the session name
for this client.

- Codex uses `codex-$CODEX_SESSION_ID.json`.
- Claude uses `claude-$CLAUDE_CODE_SESSION_ID.json`.
- Antigravity CLI uses `agy-<conversationId>.json` with the SessionStart ID.

For unrelated work in the same session start fresh with `-2`, `-3`, etc.
before `.json`. Never delete a task file without authorization.

## Schema

Use only these JSON fields. Keep `cwd` absolute and line IDs stable.
Tasks and lines use `pending`, `active`, `blocked` or `done`.
Use two-space indentation and one trailing newline from the first write.
In JavaScript, use `JSON.stringify(task, null, 2) + "\n"`.

```json
{
  "title": "Export formats",
  "cwd": "/work/app",
  "status": "active",
  "note": "Check the CLI export against the sample.",
  "constraints": [
    "no push"
  ],
  "resume": "The supplied sample is in /tmp/orders.tsv.",
  "lines": [
    {
      "id": "L1",
      "outcome": "CLI exports TSV",
      "source": "TSV for the CLI",
      "status": "active"
    },
    {
      "id": "L2",
      "outcome": "Web exports CSV",
      "source": "CSV for the web",
      "status": "done",
      "evidence": "Downloaded CSV matched the expected rows."
    }
  ]
}
```

- `note` gives the next action, the blocker, or the delivered result in one
  sentence. For a user decision, include the question and recommendation
  and ask in chat.
- `constraints` is an optional array of still-binding, task-wide user
  requirements, exclusions and permissions. Quote each once, with its scope.
  Scope one-off approvals to their line and retire them once used.
- `resume` is one short optional string. Replace it as a whole. Include
  only live facts that change the next action and cannot be recovered from
  the other fields or Git, such as a worktree, job or artifact path. Give
  temporary limits an expiry. Drop resolved details, dead handles, command
  history and guesses. When editing an old array, keep only what still
  matters in one string. Omit empty optional fields.
- Give each independently verifiable outcome a line in delivery order,
  including distinct modes, entry points and open tracker outcomes.
  Keep routine steps and checks on the outcome they serve.
- `source` quotes the binding clause or cites a specific spec or tracker
  item plus the user's current changes verbatim. Preserve conditions and
  exceptions. Keep proposals, host conditions and workarounds out of
  requirements.

## Updates and recovery

Update on scope, decision or status changes. Batch related changes together.
A correction replaces the affected wording in place. Keep unaffected
requirements verbatim. Remove stale assumptions and superseded quotes from
every field. Reopen a line and clear invalid proof if the result changed.
For example, switching only the CLI from CSV to TSV gives the file above.
The web result and “no push” still hold. For a separate decision document,
update the decision there and reference it here.

Queue new outcomes as `pending`. At most one line is `active`, main's current
focus. Delegated work stays `pending` until integrated and verified. Record
`evidence` for every `done` or `blocked` line, giving the check and result or
the concrete blocker. For a cancellation, cite the stop instruction and mark
the line `blocked`. Resume canceled work only on explicit request.

After a reset, use the matching unfinished file, including its number.
Hooks may show only open lines. Read the missing details you need and
patch the file on disk by ID, preserving omitted lines. A session taking
over the task copies the current file to its own path. Preserve order,
IDs, scope and statuses unless new evidence changes them. A missing line
status means `pending`.

The latest applicable user instructions govern. Reconcile conflicts with
the original sources before relying on the file or a summary. Verify
mutable facts such as running jobs. Continue the active or next pending
outcome only when its blockers are resolved.

Before stopping, align the task status and note with the lines. Mark the
task `blocked` when it cannot proceed and `done` only when every remaining
request is verified and no line is `active` or `pending`. Drop `resume`
unless there is still something to hand off.
