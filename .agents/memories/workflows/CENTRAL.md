# Central Task Ledger & Proof Workflow

Central is the sole task ledger and single source of truth across machines for
multi-step project work, session continuations, verifiable proof, and handoffs.
Skip Central for single-step edits, pure lookups, and direct answers.

## Before starting work

1. **Continuing or resuming a prior session**: query Central FIRST before
   scraping local transcripts:
   - MCP: `list_work(session_ref="<prior-session-id>")` or `search_central(query="...")`, then `get_work(work_id="...")`.
   - CLI: `central ls`, `central show <id-or-url>`, or `central search "<query>"`.
2. **Starting multi-step or long-horizon work**: create (or update) a Central
   task BEFORE editing code or running long investigations, attaching your
   current `Central session_ref` (injected on `SessionStart`, e.g.
   `mekugi:<id>`, `claude:<id>`, or `agy:<conversationId>`) and `host` so
   hooks automatically capture progress, provenance, git snapshots, and
   stop-gate checks.
   - MCP (preferred when the `central` MCP server is available):
     - `create_work(title, host, cwd, mode, session_ref, note, lines=[{id, outcome, source, status, evidence?}])` or
       `sync_task(slug, host, client, session_ref, title, cwd, status, note, constraints, resume, lines=[{id, outcome, source, status, evidence?}])`.
   - CLI fallback (when MCP is unavailable):
     - `central task create --title "..." --cwd "$PWD" --mode routine|long_horizon --session "<session_ref>"`
     - `central task line <work_id> L1 --outcome "..." --source "..." --status active`

## Maintaining task lines & status

- Keep **at most one** line `active`; set queued items to `pending`.
- Cite the requirement in every line's `source` (user words, ADR, doc, or issue).
- Record concrete `evidence` (command + result or concrete blocker) on every
  `done` or `blocked` line.
- Update single lines without resending the whole task:
  - MCP: `upsert_task_line(work_id, line_id, status, outcome?, source?, evidence?, task_status?, note?, resume?)`
  - CLI: `central task line <work_id> <line_id> --outcome "..." --source "..." --status done|blocked|active --evidence "..."`
- Update task status when pausing, requesting review, or finishing:
  - MCP: `update_work_status(work_id, status="active"|"review"|"blocked"|"done", note?, resume?)`
  - CLI: `central work-status <work_id> active|review|blocked|done --note "..." --resume "..."`
- Do not use client built-in todo/task tools when tracking in Central.

## Verifiable proof & handoffs

- Wrap key verification commands so output and pass/fail counts attach as a
  machine-verifiable `check_result` artifact:
  - CLI: `central check --work <work_id> -- <cmd...>`
  - Or MCP: `add_artifact(work_id, kind="check_result", title, status, payload)`
- Capture git commits/diffstat/patch snapshots before finishing or handing off:
  - CLI: `central capture-git --work <work_id>` (the `Stop` hook also captures
    deduplicated snapshots automatically when `session_ref` is attached).
- **Final replies auto-route to Central (do not duplicate)**:
  - On `Stop`, the Central hook automatically routes your final assistant reply
    as a `note` comment onto your attached work item/run (or threads it onto
    the pending Central comment you were replying to).
  - Do **NOT** call `add_comment` just to repeat your final response.
- **When to call `add_comment` explicitly**:
  - Cross-session coordination on a *different* work item or run.
  - Anchored inline annotations on a `task_line`, `log_range`, or `diff_range`
    (`target_ref`).
  - Structured escalations or handoff markers (`kind="blocker"`, `"decision"`,
    `"correction"`, or `"follow_up"` — note `blocker`/`decision` trigger ntfy):
    - MCP: `add_comment(target_type="work_item", target_id=work_id, author="agent:<client>", kind="blocker"|"decision"|"correction"|"follow_up", body, session_ref)`
    - CLI: `central comment --target-type work_item --author agent:<client> --kind blocker --session <session_ref> <work_id> --stdin <<'EOF' ... EOF`
- For non-intrusive status updates during long work, call `post_progress`
  (hooks also stream 60s-throttled progress and skill/instruction/memory
  provenance automatically once `session_ref` is attached).
