# resource_watch changelog

## 2.0.0

Move temporary storage sampling into the environment watcher. Include
workspace and tmpfs space and debounce CPU and RAM pressure across sessions.
Show the latest resource snapshot only when a resource alert fires.
Include the top three CPU and RSS consumers on CPU or RAM spikes.

## 1.1.1

- Throttle failed session scans for 30 seconds without resetting the
  last warning or delaying filesystem pressure alerts.

## 1.1.0

- Measure allocated session space with `du` at most every 30 seconds.
- Check free space every time and share pressure alerts per filesystem.
  Warn immediately on escalation. Re-arm a tier after 128 MiB recovery.

## 1.0.0

- Warn agents via hook additionalContext on two independent thresholds:
  - Agent's own `$SESSION_TMP` usage crossing 250 MiB, 500 MiB, 1 GiB, 2 GiB, 3 GiB, ...
  - Whole `TMPDIR` / `/tmp` free space dropping below 2 GiB, 1 GiB, 500 MiB, 250 MiB.
- Track per-session watermark state under `$XDG_STATE_HOME/tmp-storage-warn` so
  each crossed tier warns once and resets automatically when space recovers.
