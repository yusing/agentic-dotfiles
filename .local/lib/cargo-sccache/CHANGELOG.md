# Host sccache watchdog

## 1.0.1

Separate the stall, client-side switch, and recovery decisions from process
and file access so they can be tested without waiting on real timeouts.
Thresholds and probes are unchanged.

## 1.0.0

One observer per cache endpoint checks long-running requests. It never stops
a daemon or retries a real compile. A failed cold compile probe must repeat
without compiler progress; the client path must then produce and retrieve
an artifact before new calls switch. Normal compilation resumes after a
successful cold probe. Explicit client mode and debug logging take priority.

For the default endpoint, see `cargo-sccache/4226/monitor.log` under
`XDG_RUNTIME_DIR` (or the user's cache directory). It records the waiting
client PID and its parent command. Already submitted calls stay with their
original daemon.
