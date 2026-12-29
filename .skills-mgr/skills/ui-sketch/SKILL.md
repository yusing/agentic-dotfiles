---
name: ui-sketch
description: Propose and preview UI changes before editing code using a style-matched standalone HTML sketch (captured at 2x) or styled TUI/ANSI mockup. Use when the user asks to propose, sketch, draft, or preview a UI, layout, or visual change before implementation.
disable-model-invocation: false
---

# UI Sketch

Produce a faithful visual proposal for a UI change so the user can review and settle the
direction before any project code is edited.

Keep this stage read-only for the target repository: write sketches and captures to a session
scratch or artifact directory (never inside the tracked repo). Label every sketch clearly as a
proposal. Once approved and implemented, verify the real component or story per `FRONTEND.md`;
never substitute a sketch for implementation proof.

## 1. Diagnose the current UI

Unless the user asks for a visual-only critique from a screenshot alone:

- Inspect the affected components, stylesheets, design tokens, and any project design guide
  (such as `DESIGN.md` or component kit rules) alongside `FRONTEND.md`.
- Identify the concrete root causes of what reads poorly (token or CSS overrides, dead reserved
  space, missing contrast or grouping, layout shifts, dishonest loading/error states).
- Note what the current UI already displays (fields, controls, shortcuts, icons, scrolling) so
  the proposal preserves familiar behavior unless the user asked to remove it.

## 2. Match the real design system

Extract and reuse the app's actual visual language instead of generic defaults:

- Copy the real semantic tokens (surfaces, borders/rules, ink, muted text, accent, warning,
  error, radii, typography, spacing) for every supported theme (for example, Dark and Light).
- Reuse real component framing and neighboring controls (such as a surrounding composer, header,
  or sidebar strip) so alignment, density, and visual weight read in context.
- Follow the project's design rules and `FRONTEND.md`: no focus borders, no stacked
  border + background + elevation, sibling-only dividers, single-surface padding, layout-matched
  skeletons instead of "Loading..." text, syntax-highlighted code, and realistic icons.

## 3. Build the sketch

### Web, desktop, or cross-surface UI (standalone HTML)

Create a self-contained HTML board in scratch storage covering:

- **Current vs. Proposed**: reproduce the exact failing case or user-supplied text first, then
  the proposed version right below or beside it in real neighboring context.
- **Key states and realistic content**: include realistic domain text, long/wrapping text,
  multi-item or multi-turn cases, pending/skeleton, warning/retrying, error, and empty states
  where relevant. Avoid lorem ipsum, placeholder boxes, or mostly-skeleton demos.
- **Themes and widths**: show every supported theme (e.g. Dark + Light) and narrow/mobile widths
  whenever layout or reflow changes.
- **Cross-surface companion**: when a change spans Web UI and TUI (or desktop), include a
  matching companion section on the same board using one shared visual grammar.
- **Real typography and clean handoff**: load the project's actual fonts so the render does not
  fall back to system fonts. When inlining base64 font data for offline or remote-browser
  rendering, also write a lightweight readable HTML copy (without base64 blobs) so downstream
  implementers can inspect the exact CSS and DOM cleanly.

### TUI-only UI (styled ANSI / terminal preview)

- Show **Current vs. Proposed** with real color, dim/bold contrast, gutters, and hanging indents
  so visual hierarchy is actually visible (never plain monochrome text that hides contrast).
- Include realistic widths (for example, standard 80-column and narrow wrapping widths) and
  state variants (active, multi-item, error).

## 4. Capture, inspect, and present

For HTML sketches, render in a real browser via Ardia MCP (`browser_repl`):

1. Load the HTML in a new tab. When the browser runs on another host (such as remote Ardia),
   `file://` paths on the agent machine are unreachable; open `about:blank` and inject the
   self-contained HTML (with inlined fonts/assets) via `document.open(); document.write(html); document.close()`.
   Wait for `document.fonts.ready` and verify the intended fonts loaded and applied.
2. Capture at 2x device pixel ratio (Retina). Inspect native pixels for clipping, wrapping,
   contrast, alignment, and accidental borders before sharing. Crop dead margin without losing
   context or scaling down.
3. Close temporary capture tabs afterward. Only open or leave a live Ardia tab when the sketch
   is interactive and needs the user to test interactions (or when inline image rendering is
   unavailable).

Present the proposal concisely:

1. **Why the current UI fails**: concrete root causes with file/line references when inspected.
2. **Proposed direction**: concise summary of layout, hierarchy, token, and state changes.
3. **Preview**: inline 2x screenshot (or styled ANSI preview for TUI) plus links to the sketch
   file(s). Do not direct the user to a page or open a browser tab for static sketches; only
   open an Ardia tab when there are interactions for the user to try out or inline image
   rendering fails.
4. **Open choices** (only if a material tradeoff remains): state options, consequences, and a
   recommendation.

Wait for the user's approval before modifying project code.

## 5. Handoff after approval

When the user approves (whether implementing directly or spawning a tracked task):

- Pass the readable HTML sketch, the 2x reference PNG, the settled design summary, and the
  verified codebase touchpoints as implementation context.
- After building the real UI, validate with real running screens or Storybook stories, `togi`,
  and tests per `FRONTEND.md` and `TOGI.md`.
