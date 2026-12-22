# Frontend

A project's design guide (such as a `DESIGN.md` beside its UI) and its established component kit own
the visual and interaction decisions for the surfaces they cover: tokens, spacing, alignment,
components, and control patterns. The skills below fill only what the guide and kit leave open; when
a skill's advice conflicts with them, follow the project. Generic defaults erode an established
app's conventions.

Use applicable visual direction before building or redesigning a page. Consult technical guidance
when it can change an implementation decision; defer finished-UI review until there is a UI to
review. Explicit review requests keep their scope.

| Concern | Owning skill |
| --- | --- |
| Visual direction where no project guide or kit decides it: style, palette, typography, spacing, layout, and the rendered-look check in a browser | `design-taste-frontend`, for sites and their pages. No skill owns screens people work in (dashboards, lists, detail views, editors); match the surrounding design there |
| Interaction states (loading, empty, error, disabled), accessibility, responsive behavior, stack-specific implementation, and reviewing finished UI code for them | `ui-ux-pro-max` |

Where `design-taste-frontend` applies, it decides visual tokens. Take colours, typefaces, and
spacing from its dealt style, overriding default model font lists and `ui-ux-pro-max` style,
palette, or font recommendations, so they never compete for the same decision.

For component-only changes, match the surrounding design.

Crop unnecessary whitespace from screenshots. Keep neighboring elements
and the spacing needed to judge alignment. When combining images, pack
the crops tightly without scaling them down. Montages and thumbnails are
fine for overviews. Only native-resolution images count as visual
verification.

When the user rejects the existing visual direction, treat it as a baseline, not a target.

Prefer elevation and visual separation without borders or large gaps.

## Larger UI work

Default to two design stages for new or substantially reworked screens,
shared components, or responsive shells.

Local changes, like a one-line fix or moving an existing control, skip both
design stages, the UI plan, PDF and Markdown record if shared patterns and
responsive behavior stay intact. Match the surrounding UI, verify the
affected behavior and update the affected Penpot boards and screenshots
to match the running UI.

Use the project’s private Penpot file as the editable design source. Before writing through
MCP, confirm the active plugin session points to the intended file and page. If MCP is
unavailable, use the editor. If Penpot itself is inaccessible, report the blocker and
keep editable studies locally with a provisional PDF for review. Verify the transfer
once access returns before calling it a Penpot handoff.

1. **Settle the visuals first.** The visual owner compares the original references and
   current UI at the same scale and in corresponding states. Build a sheet of editable
   components showing representative variants and interaction states in supported themes.
   Record which component to use where and what is missing from the local kit.
2. **Settle the layout next.** Reuse those components on named boards for affected
   screens and key states at relevant viewport sizes, including narrow widths where
   supported. Show where important controls live, what scales or reflows, and which
   regions scroll.

At each stage, pin a named version in History and inspect the saved boards before review.
Share a private editor link and board names. Keep these with the version name, decisions
and rationale in a short Markdown record so later edits don't obscure what was reviewed.
Label synthetic specimens as such. Settling is not implementation.

Once the direction is settled and implementation is in scope, build from those decisions.
Compare the running UI with the reviewed version at matching states, themes and viewport
sizes. Provide real captures or runnable stories and verify the affected behavior and
accessibility separately; green tests do not establish visual quality.

## Reviewable states

Make every condition a UI can show reachable on its own, so the user and agents can review and
live-edit it without clicking through the app, running a backend, or mocking the network. Use
Storybook's Component Story Format (CSF), the industry standard for this; choose another CSF tool
only when Storybook does not support the project's stack or build versions.

- Drive what a component renders from props. When state, data fetching, or API calls decide which
  condition shows, split a container that owns them from a presentational view that receives each
  condition as a prop; a condition reachable only through interaction cannot be a story.
- Write one story per real condition (loading, empty, error, each mode, each step of a flow), named
  for the condition, with args editable through Controls. Supply data as fixtures at the story
  boundary, such as a seeded query cache, rather than as network mocks.
- Run stories as render tests in the project's test command (Storybook's Vitest addon), so reviewed
  states are tested states, and enable Storybook's MCP addon so agents can list and preview them.
- Check a state by opening its story (a story URL carrying `args` and `globals`, or the MCP addon)
  rather than by scripting clicks through the app.
- Update a condition's stories in the change that adds or alters it. Set Storybook up when starting
  a web UI project; in an existing project without it, set it up with the first task that builds or
  restructures a component with conditional states. A small fix does not trigger the setup.

## Good UX

- Liveness: Displayed state stays current continuously as data, connections, or other users change,
  without manual reloads or stale snapshots; when a live channel drops or reconnects, show
  freshness and recovery state clearly.
- Low perceived latency: Interactions respond immediately so waiting does not stall the user's
  flow; give instant input feedback, preload or prefetch likely next views, use layout-matched
  skeletons for unavoidable waits, and keep unrelated controls interactive during background work.
- Optimistic UI: For predictable, reversible mutations, apply the expected state immediately on
  action instead of blocking on a round trip, then reconcile with the server response or roll back
  cleanly with an inline error beside the action on failure.
- Graceful degradation: When a request, live channel, optional capability, or non-critical section
  fails or is unavailable, keep the rest of the screen usable, preserve user input, and provide a
  clear recovery path instead of breaking the whole view.
- Information scent: Labels, navigation, controls, and previews indicate clearly what lies behind
  them and what an action will do, using the user's domain language so users choose the right path
  without guessing or trial clicks.
- Progressive disclosure: Present the primary task, data, and frequent actions upfront, and reveal
  secondary options, advanced controls, and supporting detail on demand where they become relevant,
  keeping each layer understandable on its own.

## Unaccepted UI approaches

- Refresh buttons: Keep displayed data up to date automatically; do not make users click to refresh.
- "Load More": Loading should be automatic when near the edge.
- "Loading" text: Use a skeleton to represent loading instead.
- Periodic fetch (polling): UI states should be server-pushed, not client-pulled.
- UI clutter: small secondary text scattered across a screen, sentences that describe what the
  screen is or is not ("These are", "are not", "does not"), and unsolicited lists of what the app
  does not require or support. Use one body text size.
- Implementation details in the UI: internal names, pipeline stages, and data-source mechanics.

## Content discipline

- Center each screen on the user's task, data, and actions. Do not turn implementation notes,
  validation caveats, or absent features into prominent UI sections.
- A result view states what happened, how well or badly it went, and why, with the supporting
  evidence beside it. Figures alone leave the user to work that out.
- Put detailed methodology and assumptions behind a clearly named disclosure or documentation
  link. Keep material limitations visible beside the affected result, stated briefly.
- Place explanations at the relevant interaction: file-handling information by the file picker,
  metric definitions by the metric, and errors by the failed action.
- Size sections to their content and importance. A report name or one-line status belongs in a
  compact row, not a large introductory panel.
