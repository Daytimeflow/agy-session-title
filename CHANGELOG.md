# Changelog

## v0.2.0 — 2026-12-09

- Added release archives with bundled runtime files, checksums, installation and uninstall scripts, and a symlink option for development checkouts.
- Added automatic write-bridge renewal prompts, connection diagnostics, and separate diagnostics for the local conversation index.
- Changed `codex` and `dsh` background model prompts to use stdin; `agy` continues to use its CLI argument.
- Extended cached bridge lifetime to seven days and improved disconnected history and local-index reporting.
- Added Chinese and English README pages and release documentation.

## v0.1.0 — 2026-12-08

- Initial Session Title plugin for Antigravity, with structured conversation titles and zero-config and background naming modes.
- Added manual-title protection, optional dynamic retitling, history preview and batch rollback, MCP App panel, and CLI tools.
- Excluded blank conversations with no human turns from history organization.
