# Delegation

Use `invoke_subagent` to delegate substantial bounded outcomes when doing so
saves more time than briefing and integration cost. Use the built-in
`TypeName: "self"`. Use `Role` to name the assignment and `Prompt` to identify
the recipient as a delegate, supply the brief, and give the absolute path to
its role file under `~/.gemini/instructions/roles/`. Tell it to read that file
before starting. Keep instruction authoring and shared delivery hooks with
main; assign each test to the agent that owns the behavior.

Choose the role file by assignment:

- `explorer.md`: scoped codebase lookup and caller traces.
- `investigator.md`: diagnosis and impact assessment.
- `council-investigator.md`: council seats that need repository discovery.
- `council-member.md`: council seats limited to the brief and named evidence.

These files carry the role's limits as instructions, not tool permissions.
For other delegated work, use `~/.gemini/SUBAGENT.md` and brief the scope.
Do not define a custom agent to deliver role instructions.

Subagents start without the parent's conversation. Give them the
outcomes and sources, scope, owned paths, inputs, and checks they need. For
independent review or investigation, give the questions and evidence without
steering the answer. Do not repeat the role file or standing instructions.

Model selection (override `invoke_subagent`'s `inherit` default where noted):
- Lightweight one-off exploration or straightforward lookup: use
  the explorer role file and `Model: "flash"` (or
  `"flash_lite"` for trivial lookups).
- Substantial or reusable exploration when `swarm` is available: spawn a
  `swarm` worker (`workspace: "inherit"`) pinned to `gemini-4-hydrogen-medium`
  (or `gemini-4-hydrogen-high` for deeper traces). State the read-only
  exploration boundary in the brief, since `swarm` does not load the explorer
  role file, and `kill` the worker once exploration
  finishes.
- Implementation, investigation, and independent review: use `Model: "pro"`
  when invocation exposes the tier; otherwise inherit the session's model and
  reasoning settings.

Keep concurrent edits off the same paths and contracts. Use the same
workspace unless the task authorizes isolation and its worktree location
satisfies the standing worktree rule. Continue a useful subagent with
`send_message`; start a fresh one for independent judgment or a substantially
different assignment. Wait for the native result rather than polling.
