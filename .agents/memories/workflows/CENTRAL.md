# Central

Keep one ledger in Central as the source of truth for working state and
attach required proof there instead of writing separate handoff files.
Use MCP, falling back to the CLI only when MCP is unavailable, not when
access is denied. If delivery fails, resolve what you can, ask only for
missing access and continue independent work. Keep the task open until
you verify the record and proof in Central.

- Resume from the attached task. For missing context, look up the session
  or search Central and read the task before digging through transcripts.
- Before editing or starting a long investigation, create or reuse the
  task with the host, working directory and injected `session_ref`.
- Run each check directly in its own call with the working directory set.
  Don't wrap it in a shell or `central check`. If proof is missing, attach
  a `check_result` with the actual command, directory, exit code and
  excerpt. Don't infer success or rerun a check just to record it.

## Ledger structure

- Field roles: put user rules and red lines in `constraints`, compact
  working state (phase, branch/worktree, key decisions) in `note`, the
  exact next step, blockers and file/line pointers for a fresh session in
  `resume` (clear `resume` on completion), and short final results,
  commit SHAs or check summaries (under ~800 chars) in line `evidence`.
- Keep one top-level line per requested outcome (`L1`, `L2`, ...). When
  an outcome spans multiple stages, split it into nested child lines
  (`L10.1`, `L10.2`, ...) using `parent_line_id` in `upsert_task_line`
  (two levels max; keep the parent `active` with at most one active child
  and close all children before marking the parent `done`).
- Update the active line via `upsert_task_line` at each stage boundary,
  decision or context reset (`new_context`). Set the task status on
  pause, review or completion.
- Append intermediate findings, test output or debugging notes as anchored
  `task_line` comments (`add_comment` with `target_type: "task_line"`
  and `target_ref: line_id`) instead of appending paragraphs to
  `evidence`.

## Proof

- For screenshot, audio or video proof, use stdio MCP `attach_proof`
  with `work_id`, an absolute local `file_path` and the relevant
  `line_id`. If unavailable, use
  `central attach-proof --work ID --line L1 FILE`. Omit the line for new
  task-wide evidence. To correct an upload in place, pass its ID as
  `replace_artifact_id` (CLI: `--replace-artifact-id`). For Git projects,
  pass the working checkout as `cwd` (CLI: `--cwd`) so the branch, HEAD
  and subject come from that worktree at upload time. Find the ID via
  `get_work` with `include: ["media"]`. Replacement keeps the title,
  line, session and pin unless you override them. Check recordings for
  private material before uploading. Don't paste base64 into the ledger.

## Coordination

- On delegation, attach to and read the assigned task or run instead of
  starting another.
- Relay my request and corrections verbatim with original attachments,
  verified context, destination and open decision owners. Separate your
  assessment. For decisions I give Astra, relay originals without changing
  scope, choosing a design or adding a brief. Ask if unclear.
- Reserve explicit comments for coordination, anchored feedback,
  `task_line` progress notes or a structured handoff, not a copy of the
  final reply.
