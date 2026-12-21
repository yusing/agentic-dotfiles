# Work board

A native Herdr side pane showing what agents are doing now and what comes next.
Current work includes its latest step, any blocker, and its outcome lines;
completed work stays collapsed below the queue. This is a work outline, not a
Kanban or issue tracker. Agents write task files on the development machine.
Laptop and MacBook viewers read that source over Herdr's existing connection;
there is no sync or separate server.

## Install

On the development machine, with Bun installed:

```sh
compile-agent-tools
bun ~/.config/herdr-app/build-mods.ts
```

The compiler installs `~/.local/bin/agent-work-watch`. Keep that directory in the
source machine's PATH. Copy this mod's generated `main.js`, `mod.json`, and `work.svg` to
`~/.config/herdr-app/mods/work-board/` on each viewer, then run there:

```sh
herdr-app check ~/.config/herdr-app/mods/work-board
```

The viewer needs the mod, not Bun or a copy of the task files.
Keep generated mod and source watcher versions together when updating.

## Task files

Each agent session keeps one JSON file per task in
`$XDG_STATE_HOME/agent-work/`, or `~/.local/state/agent-work/` when unset,
named `<client>-<session id>.json`. A later unrelated task in the same session
adds `-2`, `-3`, and so on. The client prefix (`codex`, `claude`, ...) is the
owner label shown in the pane. A session resuming a task copies its file to its
own name, so among one client's tasks with the same title and directory, the
pane shows only the most recently updated file and retires the older copies,
even when the newest is dismissed. The retired files stay on the source.

```json
{
  "title": "Implement login",
  "cwd": "/home/me/projects/app",
  "status": "active",
  "note": "Check the error shown for an incorrect password.",
  "resume": "The test account is in the staging fixture.",
  "lines": [
    {
      "id": "L1",
      "outcome": "Wrong password shows an error",
      "source": "Issue 12",
      "status": "active"
    }
  ]
}
```

`status` on the task and on each line is `pending`, `active`, `blocked`, or
`done`. The pane groups tasks by their absolute directory (`cwd`). It can
display files without `note` or `lines`. The watcher sends the note and
each line's ID, outcome and status to the viewer. Task-wide `constraints`,
the optional `resume` string and each line's `source` and `evidence` stay
on the source machine.

Each task shows active and blocked lines in full. Pending lines get one
row with a tooltip. Expand **Lines** to see every outcome, including
completed ones. The file's modification time is the task's update time.
Only the main session writes the file. Terminal activity and session
closure leave the status unchanged. The shared `TASK-FILE.md` guidance
covers multi-step project work in Codex, Claude and Antigravity CLI.
Short tasks and question-only sessions write no file.

When a task needs a user decision, the agent marks it `blocked`, puts the
question and recommendation in its note, and asks in chat. It appears under
**Now** with an inline **Blocked** label. The pane has no answer buttons;
after the user resolves the question, the agent sets the task `active`.

A file that is not valid JSON, or has a malformed field, still appears with a
**Task file problem** line. The pane keeps the task's last good content when
it has one. Unfinished work untouched for a day shows as idle.

## Open on a viewer

In the personal layout, click **Work** in the switch at the top of the side
panel. Click it again to hide the side panel; while it is hidden, the button at
the left of the tab strip reopens the space's last panel. It shares the same space as Files, Git,
Plane, and OpenProject, preserving each space's panel choice and each panel's
width. Work starts at 368 pixels wide and can be resized to 280 pixels.
It does not create a terminal tab.

Deploy the maintained `layouts/personal.json` and `mods/status-tabs/main.js`
alongside the mod when installing on another viewer. Preserve any independent
viewer customizations rather than replacing those files blindly. The layout's
`side` column holds the switch and a `panel` stack with a `work` child whose
`content.mod` is `"work-board"`; the switch and the per-space restore select
that child.

By default, Work reads **all task files on the active space's machine** and
groups them by their directories. Changing terminal directories or switching
between projects on that same source does not hide work elsewhere. This is
reported work, not an automatic agent inventory.

To pin the source rather than follow the active space's machine, set the Work
layout block's `content.props.source` to its machine alias. `source: null`
means the viewer's own machine. Optionally supply `project` to show only one
directory; omit it for the all-project view:

```json
{ "mod": "work-board", "props": { "source": "dev" } }
```

Use the development machine's name from `hc machine ls` **on that viewer**.
A connection check from a viewer, which prints the current snapshot at once:

```sh
hc exec --on dev agent-work-watch
```

Updates are pushed by the source. While visible, the pane keeps one
`agent-work-watch --after <token>` call open on the source. The watcher answers
as soon as a task file or dismissal changes, or after a minute without a
change, and the pane immediately opens the next call. The watcher uses inotify,
falling back to checking file metadata every second when the machine has no
inotify instances or watches left. Herdr cannot cancel a call, so hiding the
pane, closing it, or switching its source leaves the open call running until
its next change or that minute ends.

Switching sources requests a fresh snapshot. The pane can wait for changes
on two sources at once, with one watch per source. If both watches are still
running when you visit a third source, you can see its first snapshot while
live updates wait for a watch to finish. Local and remote snapshots have
separate slots, so a slow remote read leaves the local source available.

When the source is the viewer's own machine, no call waits. Herdr's folder
watch wakes a one-shot `agent-work-watch --timeout 0` read, and the pane also
rereads at least once a minute, because on Linux Herdr's folder watch skips
Git-ignored folders. If the folder watch fails, the pane waits on the watcher
as it does for another machine.

Failed calls keep the source's last received work with an error and retry with
a growing delay, up to a minute. A watcher that answers at once without a change
is treated as a failure, so a broken source cannot make the pane spin. Changing
source hides the previous source immediately.

Each directory contains a collapsible outline of task cards with outcome
progress bars: **Now** shows active and blocked work, **Next** shows pending
work, and **Done** expands the directory's completions. Directories with work
under **Now** come first; within that and the remaining directories, the most
recently updated directory comes first. Header controls switch grouping between
**Project**, **Status** (`Blocked`, `Active`, `Pending`, `Done`), and
**Client**, and can hide stale/idle tasks older than a day. Search and live
status/client filter pills narrow the board locally without extra source reads;
clicking a task title opens a detail view with its full Markdown note, complete
outcome ledger, copy actions, and dismiss/restore controls.

## Dismiss and restore

Use the × beside an item to dismiss it. The pane writes an empty marker of the
same name in the source's `agent-work/dismissed/`, so dismissal survives
hiding/reopening, app reload, and another viewer. It does not delete the task
file or change its status. A later write to the task file shows the task again.

**Dismissed** lists hidden items grouped by directory, with **Restore**
beside each, which removes the marker. An unsuccessful dismissal leaves the item
in place and shows the error. Markers without a task file are ignored. Nothing
expires or deletes task files automatically; delete them on the source when no
longer wanted.

## Checks

Author `entry.js`, the shared UI, and the watcher contract in
`~/.local/lib/agent-work/`, then regenerate the mod with
`bun ~/.config/herdr-app/build-mods.ts`. Focused checks from the configuration
repository:

```sh
compile-agent-tools
bun .config/herdr-app/build-mods.ts
bun test ./.local/tests/agent_work_watch_test.ts ./.local/tests/herdr_app_work_board_test.ts
```

The watcher suite runs the watcher against temporary task files, including
waiting, wakeups, dismissal, and malformed files. It exercises whichever of
inotify or the metadata fallback the machine allows. The pane suite exercises
the generated native consumer with host mocks. Also run `herdr-app check` and
inspect a running viewer: mocks and the initial check do not establish layout
or interaction.
