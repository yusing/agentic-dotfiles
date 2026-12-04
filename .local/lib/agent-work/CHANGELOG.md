# Changelog

## 1.1.1

Build with scriptc using native Node APIs for delays and snapshot hashing.
The snapshot token remains opaque to the Herdr Work pane.

## 1.1.0

Wait at most 60 seconds by default, so calls a closed or redirected Work pane
leaves behind end within a minute.

## 1.0.0

Print agent task files as one JSON snapshot for the Herdr Work pane. Answer at
once when the state differs from the caller's token, otherwise wait for a task
file or dismissal marker to change, or for the timeout. Fall back to rescanning
file metadata every second when inotify instances or watches are exhausted.
Flag malformed task files and fields instead of dropping the task.
