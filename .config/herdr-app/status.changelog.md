# Changelog

## 1.1.0

Remove the Grok usage meter: the `grok` module, its xAI token refresh, and its usage cache.

## 1.0.0

Delegate Codex and Claude usage to the compiled herdr-ai-usage helper, which shows
5h and weekly limits separately, labeled 5h and W only when both are available. Retain existing application, Grok, and system metrics.
