# Work-item panels

`WorkItemsPanel` supplies the native list/detail interface used by Plane and
OpenProject: per-space project selection, cached content, asynchronous reads,
debounced project search, near-bottom prefetch, Markdown descriptions and comments.
While a mod copy lives, each space keeps its own view: switching away and back
returns to its unsaved form draft, opened item, search text and filters.
Plane extends `WorkItemsPanel` with a web-like interface: segmented filter chips
(State Group, State, Type, Priority, Label) with `is`/`is not` toggles and searchable
multi-select popovers, List and Kanban Board layouts, grouping and ordering
options, inline State/Type/Priority/Label edits, clickable parent and sub-work items,
Markdown comment posting, and full create/edit/delete; OpenProject is read-only.

## Build and use

Native mods cannot import outside their own directory. Edit this library and the
mod's `entry.js` / `provider.js`. Shared styled controls, typography and surfaces
live in [`../ui.js`](../ui.js), which also serves Git and the status bar. Use those
components when changing the interface so all panels follow the same theme and
interaction treatment. The Plane build uses the helper's locked
dependencies; install them first if they are not already present. Run from the
configuration repository root:

```sh
(cd .local/lib/plane && bun install --frozen-lockfile --ignore-scripts)
bun .config/herdr-app/build-mods.ts
herdr-app check .config/herdr-app/mods/plane
herdr-app check .config/herdr-app/mods/openproject
herdr-app check .config/herdr-app/mods/git-status
herdr-app check .config/herdr-app/mods/status-tabs
```

The build updates Plane and OpenProject's self-contained `main.js` files and
the mod-local `ui.js` files used by Git and the status bar. Herdr hot-reloads them.
These generated files are checked in so deployment needs no build step. Bun is
the build tool; the panel itself runs in Herdr's native JavaScript runtime.

Plane reads its credentials natively and shares the helper's work-item operations.
On POSIX systems it checks file permissions when the credential contents change;
reload the mod after changing permissions alone. Rate-limit retries use native
timers. On Windows, credential validation uses the installed Plane helper.

OpenProject reads its configuration natively before each query and reuses the
parsed contents until they change. Concurrent queries share a Bun YAML parse;
configuration and credentials remain only in memory, never in process arguments
or mod storage.

A new mod's entry follows the existing consumers:

```js
import { WorkItemsPanel } from "../../lib/work-items/panel.js";
import { provider } from "./provider.js";

export default class Tracker extends WorkItemsPanel {
  init(_props, cx) { super.init(provider, cx); }
}
```

Add the mod to the build script and provide its native manifest and matching
`mods/<id>/<id>.svg` asset. Keep service configuration and credentials in the
provider, outside mod storage.

## Provider interface

Providers supply `id`, `title`, `itemsLabel`, and these asynchronous methods:

| Method | Result |
| --- | --- |
| `projects()` | Projects with string `identifier`, `name`, optional `code` |
| `list(project, limit, search, previous?, filters?)` | `{ items, matched }`, an ordered prefix of at most `limit` matching items and the total match count |
| `get(identifier, context?)` | Full item, including Markdown `description` |
| `comments(identifier, context?)` | Comments with string `id`, Markdown `body`, optional `author` and ISO `created_at` |

Items have string `identifier` and `title`; optional display fields are `reference`,
`state`, `priority`, `labels` (strings), `type`, `assignee`, and `parent`.
The optional read context is the selected cached item. Providers may preserve
non-secret routing metadata on items; the cache passes it through unchanged.
Providers must support reads without context and ignore context from another service
or workspace. Context does not replace fresh content or mutation revision checks.
Providers own search semantics and paging; lists must include the whole project
scope, rather than filtering only an already loaded page. OpenProject retains
its server's default open-status scope and searches subject or ID. Plane searches
titles case-insensitively within the selected project. A full Plane item identifier
or a numeric query selects that exact item, combined with any active filters.

Plane loads a complete project snapshot once for broad title searches, filters
and display prefixes using unexpanded paged work-item reads in parallel with the
project's state, type, and label catalogs. Exact-ID searches go directly to the item
while the snapshot is unavailable. Returning to the panel reloads the snapshot
(queuing a reload if one is already in flight); successful edits update the
cached snapshot in place and construct the returned item from the write response
when catalogs and parent sequences are already known. Expanded item responses
include status, labels and parent details; expanded comments include readable
author names. Opening an item needs no catalog, parent or member lookup. Item
addresses survive mod reloads in the existing cache, so fresh detail and comment
requests can start independently before the project snapshot finishes loading.

When scrolling grows the limit, `previous` supplies the cached prefix so a
provider can fetch only new pages. Providers can ignore this optional optimization.
An optional `refresh(project)` invalidates provider read caches. The panel calls
it and reads again whenever it comes back into view: its side panel is shown,
the window becomes active, or another space is selected. `automaticRefresh: false`
opts out of timed fetches; Plane uses this option.

An optional `filters(project)` returns `{ states, priorities, labels }` as string
arrays. The panel passes selected names as `{ state?, priority?, label? }` in the
fifth list argument. These conditions combine with search, apply before the display
limit, and participate in cache identity. Clearing filters preserves the search.

The optional editor uses title, state, priority, labels, parent and Markdown
description. An editable provider supplies `defaultPriority`,
`fields(project)` returning `{ states, priorities, labels }` as string arrays,
`save(project, base, fields)` returning `{ item, warning? }`, and `remove(item)`.
`base` is null for creation. Providers own validation and revision checks and
throw useful errors. Save warnings describe a successful write whose readback
failed; errors preserve the draft. The panel confirms the exact item before deletion.
Parent suggestions use project search; an exact identifier can also be entered.

Cache and project choices use each mod's private local storage. The cache keeps
each project's unfiltered list, plus the details and comments of the 50 most
recently opened items and the 20 most recently used search and filter lists;
older entries, including those in previously stored caches, are dropped. Cached
content appears immediately. Plane revalidates items when opened and refreshes the project
when the panel comes back into view. OpenProject also refreshes on a timer while visible, pausing during
editing or delete confirmation. Comment failures have their own retry and leave
the description available. Search and filter caches are invalidated after mutations
because their membership is provider-defined.

## Check changes

```sh
bun test ./.local/tests/herdr_app_panels_test.ts \
  ./.local/tests/herdr_app_openproject_test.ts \
  ./.local/tests/herdr_app_git_test.ts \
  ./.local/tests/herdr_app_status_test.ts
bun test ./.local/tests/herdr_app_plane_test.ts
```

Build first so consumer tests exercise current generated entry points. Native
checks validate initial construction; also inspect the rendered list, selection
controls, detail and comments in the running app.

## Git and Mekugi on remote connections

Git batches read-only commands and computes preview content hashes on the remote
machine when Python 3 is available. Unchanged previews transfer only a validator;
untracked-file previews share the same request. Machines without Python retain
the direct Git/file-read path. A failed preview preserves cached content and its
diagnostic. Folder previews read at most 50 untracked files and stop starting
batches once their preview text reaches 1 MiB; selecting an omitted file reads it
directly.

Maintained mods share a queue of at most twelve ordinary running exec calls,
reserving the remaining four native slots for viewer cleanup and other callers.
Calls remain counted until they finish, even after switching away. Under load,
reads wait for admission instead of failing at
Herdr's sixteen-call limit.

Mekugi consumers observing the same terminal context share one observation stream
and concurrent content reads. Busy updates are paced at one second. Previously
visited contexts retain one hidden lease renewal every 20 seconds so switching
does not return panel ownership to the terminal. Recovery fences stale results at
once, but waits for an outstanding poll to finish before reacquiring. In addition
to queueing, recovery may wait for the server's 18-second observation timeout.
Hidden renewals still receive
the server's publication; this optimization does not change the remote protocol.

The focused network/lifecycle checks are in `herdr_app_git_test.ts` and
`herdr_app_mekugi_test.ts`; also run `herdr_app_files_test.ts` and
`herdr_app_status_test.ts` for the other bridge consumers.
