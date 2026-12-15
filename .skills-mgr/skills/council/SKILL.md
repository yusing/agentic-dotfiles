---
name: council
description: Independent multi-agent review and deliberation. Use when the user requests council, or an important decision remains unsettled after investigation.
disable-model-invocation: false
---

# Council

Use when explicitly requested, or when an important decision remains unsettled after investigation.
An explicit request does not require established alternatives; members may discover objections and
alternatives during assessment. State the target, output, evidence boundary, assumptions, exclusions,
and authority. For Kantei change reviews, follow `KANTEI.md`.

## Composition

User-specified members and their configurations take precedence over council defaults.

Use the smallest useful council: 2 members by default, 3 for interacting concerns,
4 only for exceptional difficulty that benefits from additional viewpoints. With fewer slots,
batch members without exposing peers' first passes.

Match evidence access to the target. Design exploration may begin from an implementation-neutral
brief. Reviewing existing work requires the actual scoped implementation and relevant contracts.
Use investigators for evidence gathering; they occupy at most half the seats. Evidence access does
not add seats.

Require strict blindness only when the assessment needs it. In those cases, verify assembled client
context, including inherited instructions/hooks; no-history alone is not isolation. If the required
boundary cannot be maintained, report the limitation and ask how to proceed. Otherwise,
shared source evidence is compatible with independent judgments; keep first passes peer-independent.

## Member configuration

Select native council roles with unique names and self-contained, no-history briefs
(Codex: `fork_turns: "none"`). Resolve model and effort through the client's model-routing
document. Within its permitted choices, discover and select the latest available flagships
through the active host, preferring `high` effort where supported.
Use members from multiple providers when the harness exposes them, such as Claude delegates in
Mekugi; diversify the existing seats rather than adding seats solely for provider coverage.

On a fatal model/provider failure, such as an exhausted weekly usage limit, stop retrying that
endpoint and replace the affected member with an available flagship, preferring another provider.
Keep the selected effort where supported, the assigned role, and the current phase's evidence
and isolation boundaries.
Report the fallback and any lost provider coverage. If replacement would violate user-specified
membership or configuration, request approval instead; continue independent work.

## Deliberation

Use CORE.md’s file handoff rule. Keep the repo read-only. Use a private,
harness-provided session directory if available; otherwise create a private
task directory outside the repo (e.g. `mktemp -d`). Write the evidence manifest
in `brief.md` and assign separate member outputs per phase. Share only the
artifacts each member may access in that phase.

1. **Answer:** collect independent answers before opening peer files or
   relaying investigator findings. Wait for every member.
2. **Review:** choose one member as finalizer. Give it all answers and ask it
   to identify material disputes and gaps in a review file.
3. **Resolve:** other members read the answers and latest review, then record
   whether their concerns are satisfied or what remains. The finalizer reads
   their replies, writes an updated review, and reports only its path and
   status. `ready` requires everyone's explicit satisfaction (acknowledged
   dissent is allowed). Repeat on `needs-replies` only while targeted exchanges
   can help; `stalled` means unresolved concerns must be carried forward.
4. **Final:** give the finalizer all artifacts and ask for one user-ready
   `final.md` that preserves uncertainty and dissent, not a vote tally.

Main routes the files and reads only `final.md` for delivery. Report blocked
coverage rather than inventing consensus. Clean up only Council-owned temporary
files after delivery; leave harness-managed session directories alone. Council
assesses the target; it does not authorize edits or a fix-and-review loop.
