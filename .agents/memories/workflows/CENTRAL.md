# Central Task Ledger & Proof Workflow

Central is the sole cross-machine ledger for multi-step, delegated or long
work, continuation, proof and handoffs. Outside coordination, skip
single-step edits, pure lookups and direct answers. Discover deferred tools
first. Use Central MCP for all ledger operations. Only if unavailable use
`central` CLI (`--help` for syntax). Never wrap commands with it.

## Coordination

- For delegated work `attach_session` with `target_type` (work_item or run),
  `target_id` and injected `session_ref`, then read the target.
- Relay my request and corrections verbatim with original attachments,
  verified context, destination and open decision owners. Separate your
  assessment. For decisions I give Astra, relay originals without changing
  scope, choosing a design or adding a brief. Ask if unclear.

## Before starting work

- Continuing: query Central before scraping transcripts. Use `list_work`
  with the prior session ref or `search_central`, then `get_work`.
- Before editing or long investigations, `create_work` or `sync_task`
  to create or update. Include title, cwd, lines, host and current injected
  `Central session_ref` so hooks capture progress, provenance, Git snapshots
  and stop gates.

## Maintaining task lines & status

- One `active` line at most; queue as `pending`. Cite user words, ADR, doc or
  issue in every `source`. Record command and result or concrete blocker as
  `evidence` for each `done` or `blocked` line.
- Use `upsert_task_line` for individual changes, not whole-task rewrites.
  `update_work_status` on pause, review request or completion. No client
  todo/task tools alongside Central.
- Use `post_progress` for quiet updates. Attached hooks stream throttled
  progress (60s) and skill/instruction/memory provenance.

## Verifiable proof & handoffs

- Run each check directly in a separate call with tool working directory
  set. Never wrap in shells or `central check`. Hooks capture recognized
  test/build/lint/review commands, runs, logs and exit status; Stop also
  captures Git changes. Don't rerun just for proof.
- If `get_work` lacks a check, `add_artifact` (kind `check_result`) with
  actual command, cwd, exit code and output excerpt. Never infer success
  from output or invent missing results.
- Stop automatically posts final replies as notes to attached work/runs
  or replies to pending comments. Don't duplicate with `add_comment`.
  Reserve it for coordination on another item/run, annotations anchored
  by `target_ref` (`task_line`, `log_range`, `diff_range`), or structured
  `blocker`, `decision`, `correction` or `follow_up` handoffs. Blockers and
  decisions trigger ntfy.
