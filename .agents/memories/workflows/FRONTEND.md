# Frontend

A project's design guide (such as a `DESIGN.md` beside its UI) and its established component kit own
the visual and interaction decisions for the surfaces they cover: tokens, spacing, alignment,
components, and control patterns. Generic defaults erode an established app's conventions.

For component-only changes and screens people work in (dashboards, lists, detail views, editors),
match the surrounding design. Compose from existing kit variants; when none fits, add a variant to
the kit rather than a one-off badge, button or card. A restyle covers every component on the
surface, including docks, prompts, queues and dialogs that still carry the old look.

Change only what was asked. Before replacing or migrating UI, list what the current one does
(fields, icons, prefills, URLs, grouping, scrolling) and check each item afterward. Don't add tabs,
sections or controls, or drop a familiar layout, without being asked.

When the user reports a visual defect, search the app for the same defect and fix every instance.

For implementation review, show the full affected component in its real
story or running screen, including neighboring controls. Label studies and
isolated details separately. Never substitute mock HTML, text glyphs for
kit icons, or screenshot-only styling for the implementation.

Before sharing, check that the intended fonts loaded and apply to the text,
inspect the icons, and compare at the reference scale in each affected
layout. Match the device pixel ratio (2× for Retina), not just viewport
width. Inspect native pixels for clipping and alignment. Crop spare space
without losing context. Pack crops tightly without resizing; thumbnails
are for orientation only.

When the user rejects the existing visual direction, treat it as a baseline, not a target.

Prefer elevation and visual separation without borders or large gaps. Never stack a border, a
background and elevation on one element.

A divider separates two siblings of the same kind. Draw none above the first item, below the last,
between unrelated blocks, or beside another line. Apply padding once per surface: content nested in
an already padded area adds none, and lines up with its neighbours.

Focus borders are forbidden: no outline, ring, border change or shadow imitating one, on any
element or its container, in any color, for pointer, keyboard or programmatic focus. Remove them
from browser defaults, global `:focus-visible` rules and kit classes such as `ring-*`. Show
keyboard focus with the background or text change used for hover or selection; a text field's
caret is enough. Keep focus order and focus return working.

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

## Layout and density

Check these with the longest realistic text, many items, one item and none, at desktop and phone
widths:

- Scrolling: app screens fill the viewport and each pane scrolls on its own. The page itself does
  not scroll, and hints, composers and actions stay in view.
- Long content: nothing overflows, overlaps, or wraps one character per line. Truncated text has a
  visible way to read it in full; a `title` attribute is not one. Bound long lists.
- Empty content: render no empty rows, bordered empty boxes or reserved blank space.
- Alignment: labels, icons, controls and indents line up with sibling rows, and paired controls
  share one font and icon size. Measure edges when a new row joins existing ones.
- Row economy: keep a label, its value and its actions on one row where they fit. Don't give one
  button its own row or let timestamps and actions squeeze the content; on phones, stack them.
- Actions: prefer icon buttons with accessible names over text buttons in dense UI. Make the row
  itself clickable instead of adding an info button.
- Control scope: place a control beside the only thing it affects. One control must not silently
  change two views.
- Touch: disable hover styling, and use gestures such as swipe where they replace overlay arrows.
- Logos: use the official brand asset with a transparent background. Never draw an imitation; if
  the asset can't be found, say so.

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
- Make stories informative: realistic, internally consistent data in the real container and app
  styles, with times relative to now. A set of mostly skeletons is not coverage.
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
- Honest state: Pending, running, done, stalled and disconnected look different, and nothing pending
  looks finished. Progress bars match the number shown and never jump back. The server owns
  long-running work, so a page refresh still shows it.
- Stability: Nothing opens, closes, moves or loses content unless the user acts on it. Background
  updates and navigation don't reopen panels, status changes don't shift the layout, and a text
  selection dragged outside a dialog doesn't close it.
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
- Triage: Let users step through items that need attention in one place with Next, instead of
  opening each from a long list.
- Content tools: Always syntax-highlight code and shell commands rather than rendering them as
  plain unstyled text. Give code, commands and messages a copy button. Open images in the page with
  zoom and pan.
- Progressive disclosure: Present the primary task, data, and frequent actions upfront, and reveal
  secondary options, advanced controls, and supporting detail on demand where they become relevant,
  keeping each layer understandable on its own.

## Unaccepted UI approaches

- Focus borders, rings and outlines: see the rule at the top.
- Refresh buttons: Keep displayed data up to date automatically; do not make users click to refresh.
- "Load More": Loading should be automatic when near the edge.
- "Loading" text: Use a skeleton to represent loading instead.
- Periodic fetch (polling): UI states should be server-pushed, not client-pulled.
- UI clutter: small secondary text scattered across a screen, sentences that describe what the
  screen is or is not ("These are", "are not", "does not"), and unsolicited lists of what the app
  does not require or support. Use one body text size.
- Plain unhighlighted code or commands: Never render code blocks or shell commands as plain
  unstyled text; always apply syntax highlighting.
- Implementation details in the UI: internal names, raw IDs, full paths, pipeline stages, and
  data-source mechanics. Tell duplicates apart with a meaningful label, such as the machine name.

## Content discipline

- Center each screen on the user's task, data, and actions. Do not turn implementation notes,
  validation caveats, or absent features into prominent UI sections.
- A result view states what happened, how well or badly it went, and why, with the supporting
  evidence beside it. Figures alone leave the user to work that out.
- Put detailed methodology and assumptions behind a clearly named disclosure or documentation
  link. Keep material limitations visible beside the affected result, stated briefly.
- Place explanations at the relevant interaction: file-handling information by the file picker,
  metric definitions by the metric, and errors by the failed action.
- Keep caveats that need no action or decision out of the main UI.
  Use a hover or focus tooltip, or a tappable info button on touch
  screens. Keep warnings that need attention visible.
- Size sections to their content and importance. A report name or one-line status belongs in a
  compact row, not a large introductory panel.
