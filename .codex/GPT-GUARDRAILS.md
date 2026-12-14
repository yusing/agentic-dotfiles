# GPT workflow guardrails

GPT-only guardrails paired with `.agents/memories/workflows/IMPLEMENTATION.md` and `.agents/memories/workflows/TESTING.md`. Skip on
non-GPT models even in a Codex/Mekugi session.

## Reading and planning

- Read contracts, consumer tests, and implementation code directly; use outlines
  only to locate bodies, never as proof of behavior.
- Carry read ranges forward and read only missing or changed ranges on return to
  an owner. Follow references only for real dependencies, compatibility
  promises, or concrete failures rather than touring adjacent subsystems.
- Before building supporting machinery for a new or disputed design, verify the
  cheapest feasibility check on existing entry points and make the smallest real
  consumer path pass. Pause and confirm before crossing into an unrequested
  runtime or language layer, adding dependencies, or introducing a new binary or
  protocol boundary.
- When a multi-part change must keep public entry points aligned or mutates
  stored data, main obtains one independent contract check before the first
  shared-owner edit (delegates reuse that result). Give the reviewer the request
  sources, ledger lines, and proposed observable cases (each citing its line)
  and ask which expected results are wrong, which cases lack a source, which
  outcomes are missing, and which cases check the wrong observation. If
  independent review is unavailable or disallowed, check locally and report that
  limit (ask first if independence was required).
- Main shares a decision brief only when a consequential choice needs explaining
  or resolving; do not restate a complete request or settled choice.

## Design and iteration

- Choose the owner by responsibility, not filename or language. Implement
  missing behavior at that owner and adapt existing resolvers/transactions
  through narrow entry points rather than copying their logic.
- Decode and validate representations by domain meaning at the boundary that
  owns them; pass typed results inward rather than reinterpreting transformed
  content. Do not swallow permission, validation, or trust failures as
  not-found or empty results.
- Prefer failure prevention through types, ownership, and ordering. Count new
  bounds, failure states, switching, concurrency, and durable state as design
  costs, and reuse valid scans, parses, inventories, and decisions rather than
  repeating work.
- Batch coupled edits before running tests rather than testing each micro-edit.
  Defer source formatting until code changes are settled unless needed to
  unblock a step. When a correction invalidates the layer or approach of
  uncommitted work, revert those obsolete edits and dependencies first instead
  of patching around leftover scaffolding.

## Verification

- Batch coupled assertions rather than gating per function or command. New
  behavior needs no prior failing run; run unchanged behavior first only to
  resolve an uncertain expected outcome.
- Confirm a regression test targets the bug by inspecting the trigger, changed
  path, and assertion. Prove it empirically against old code only when static
  inspection cannot confirm reachability (such as timing- or
  environment-dependent defects) or when requested, using an existing old-code
  check without modifying the live worktree or index.
