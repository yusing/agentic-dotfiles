# Changelog

## 1.0.0

Add POSIX shell wrapper for Claude Code that maps `-p`/`--profile` to
`--settings ${CLAUDE_CONFIG_DIR:-$HOME/.claude}/<profile>.settings.json`
without modifying `settings.json`.
