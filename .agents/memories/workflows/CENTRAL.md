# Central

Keep one ledger in Central and attach required proof there. Use MCP,
falling back to the CLI only when MCP is unavailable, not when access
is denied. If delivery fails, resolve what you can, ask only for missing
access and continue independent work. Keep the task open until you
verify the record and proof in Central.

- Resume from the attached task. For missing context, look up the session
  or search Central and read the task before digging through transcripts.
- Before editing or starting a long investigation, create or reuse the task
  with the host, working directory and injected `session_ref`.
- Update the affected outcome with decisions, actual results or the specific
  blocker. Set the task status on pause, review or completion. Leave the
  next step where someone else can pick it up.
- Run each check directly in its own call with the working directory set.
  Don't wrap it in a shell or `central check`. If proof is missing, attach a
  `check_result` with the actual command, directory, exit code and excerpt.
  Don't infer success or rerun a check just to record it.

- For screenshot, audio or video proof, use stdio MCP `attach_proof`
  with `work_id`, an absolute local `file_path` and the relevant `line_id`.
  If unavailable, use `central attach-proof --work ID --line L1 FILE`.
  Omit the line for new task-wide evidence. To correct an upload in place,
  pass its ID as `replace_artifact_id` (CLI: `--replace-artifact-id`).
  Find the ID via `get_work` with `include: ["media"]`. Replacement keeps
  the title, line, session and pin unless you override them.
  Check recordings for private material before uploading. Don't paste
  base64 into the ledger.

## Coordination

- On delegation, attach to and read the assigned task or run instead of
  starting another.
- Relay my request and corrections verbatim with original attachments,
  verified context, destination and open decision owners. Separate your
  assessment. For decisions I give Astra, relay originals without changing
  scope, choosing a design or adding a brief. Ask if unclear.
- Reserve explicit comments for coordination, anchored feedback or a
  structured handoff, not a copy of the final reply.
