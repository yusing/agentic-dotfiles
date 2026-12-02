# Changelog

## 1.1.0

Keep indexer diagnostics and surface the log on session entry. Stop indexing a
removed linked worktree and retire its XERJ index and resume state. Retry
orphan cleanup on session entry if the worker was interrupted.

## 1.0.0

Index the active Git checkout in the background and provide its local XERJ
prefix. Use XERJ's native watcher when its journal is outside the checkout.
