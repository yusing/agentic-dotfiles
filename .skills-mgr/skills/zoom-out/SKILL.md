---
name: zoom-out
description: Use when the user asks to zoom out or repeatedly corrects the agent on the same approach. Pause edits, rethink the problem and premise, and settle a replacement design.
disable-model-invocation: false
---

# Zoom out

The user asks to zoom out, repeatedly corrects the approach, or fixes are stacking on fixes.
Rethink the problem instead of patching the latest symptom. Pause in-flight implementation and
delegates, and record the pause where the task is tracked.

Keep **Reassess** strictly read-only (no code, spec, or commit changes). Once a direction is
worth developing during **Discuss**, you may write and refine the draft contract in an isolated
design branch or worktree while keeping runtime code and the main branch untouched until
implementation is approved.

## Reassess

Deliver the reassessment in this turn; gather evidence first if needed, without ending on a plan
to look into it. Lead with:

1. **Root problem**, in one sentence: usually two facts the design conflates, or one premise
   every failed fix shared (e.g. "a command wrote this file" is not "the agent authored this
   edit"). Show a real incident the premise mispredicts.
2. **Why the current approach is a band-aid**: what it repairs downstream instead of at the
   source, which proxy stands in for the real property, and the next case it still breaks.
   Include your own earlier proposals; do not defend them.
3. **Revealed behavior**: where people or agents route around the current mechanism (scripts
   instead of the provided tool, manual steps), say what the workaround gains. Those patterns
   are requirements the design missed.
4. **Structural change** that removes the class of failure, plus a falsifiable design test any
   band-aid fails (e.g. "if the presentation layer were removed, would build output still enter
   the edit record?").
5. **Open questions** and the evidence that would settle each.

Ground claims in real artifacts (sessions, logs, code, data), sampled broadly enough that a few
memorable cases do not define the design. Delegate bulk evidence gathering to read-only
investigators with fresh context and keep only compact findings. Measure quantitative claims
(token cost, size, latency) on real samples instead of estimating.

## Discuss

- **Loop when needed**: if a revised draft still feels awkward or patches around a flawed
  abstraction, discard it and run **Reassess** again rather than polishing the wrong frame.
- **Compare independently**: when the user says they have an idea, propose yours first, then
  compare both on the same real examples across measured cost, consumer familiarity (a familiar
  or pretrained interface beats a novel one that needs instructions), implementation complexity,
  and what each loses (incremental feedback, atomicity, reviewability). Adopting a familiar
  interface means matching its behavior, not just its signatures.
- **Probe instead of speculating**: run small disposable probes against the actual runtime,
  reference implementation, or prior art (including git history) to test feasibility, edge
  cases, and behavioral parity.
- **Address the real concern**: answer the concern behind a question, not only its literal
  scope. Work through consequences the user raises rather than accepting degraded behavior.
- **Stress-test before settling**: for nontrivial contracts, get an independent review (another
  model or fresh-context reviewer) of the concrete draft against the codebase and runtime.
  Verify each finding empirically to separate real defects, policy choices for the user, and
  overstated claims before presenting them.
- **Resolve systematically**: group open decisions and review findings by subsystem or theme in
  compact batches (1 to 3 cohesive choices per turn; one at a time when choices couple or
  branch), each with the concrete situation, options, consequences, and your recommendation.
  Fold settled answers into the draft design document as each batch closes, keeping main
  context clean.

## Settle

Confirm no open design questions remain. Record final decisions, corrections, and rejected
alternatives with their reasons in the design's owning document or task record, and drop
constraints that existed only for the discussion. Wait for the user's go-ahead before editing
runtime code or integrating, proposing a sequence of verifiable implementation phases when
helpful.
