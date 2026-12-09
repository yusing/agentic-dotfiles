# Changelog

## 2.0.0

Remove the `--devin` mode and its `DEVIN_PROJECT_DIR` workspace fallback with
Devin CLI support.

## 1.2.0

Include an actionable tool hint (`xerj_search`, `xerj_def`, `xerj_references`) alongside
the injected local XERJ prefix so agents use the live index instead of falling
back exclusively to raw shell search.

## 1.1.0

Keep indexer diagnostics and surface the log on session entry. Stop indexing a
removed linked worktree and retire its XERJ index and resume state. Retry
orphan cleanup on session entry if the worker was interrupted.

## 1.0.0

Index the active Git checkout in the background and provide its local XERJ
prefix. Use XERJ's native watcher when its journal is outside the checkout.
