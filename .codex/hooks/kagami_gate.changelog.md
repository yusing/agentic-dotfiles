# Changelog

## 1.0.0

Capture per-session `kagami dead` and `kagami similar` baselines at
`SessionStart`, report only newly introduced findings at `Stop` while
refreshing the baseline so a subsequent stop without further code edits
succeeds cleanly.
