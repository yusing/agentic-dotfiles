# tmp_cleanup_gate changelog

## 1.0.0

- Track temporary directories and large temporary files created or touched by
  the session across `/tmp`, `TMPDIR`, `/dev/shm`, and `$SESSION_TMP`.
- Reject `Stop` with a size breakdown when total uncleaned temporary usage is
  at least 20 MiB (configurable via `TMP_CLEANUP_GATE_TOTAL_MIN_BYTES`),
  staying silent below that threshold and ignoring Mekugi/Claude
  harness-owned entries and read-only references.
- Guard against infinite stop loops when `stop_hook_active` repeats the same
  uncleaned set.
