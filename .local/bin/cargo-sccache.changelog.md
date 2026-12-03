# Changelog

## 1.1.0

Route new calls through the shared cache in client-side mode when the
compiler path stalls. See the [watchdog diagnostics](../lib/cargo-sccache/CHANGELOG.md).

## 1.0.0

Keep downstream compiler cache entries reusable when crates.io releases of
serde and serde_core include the same generated source from different targets.
