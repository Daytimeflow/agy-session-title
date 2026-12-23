# Changelog

## [0.5.0] - 2026-12-23

- Added a toggleable **Context & Usage Monitor** (`monitorEnabled`, on by default) inside the MCP App panel backed strictly by official, local read-only data (`agy usage --json` with 45s TTL cache and local `transcript.jsonl` logs):
  - **Account Quota (Live)**: concentric dual-ring gauges (`7D` outer / `5H` inner) with reset countdowns and pacing indicators.
  - **Usage Overview (`24H` / `7D` / `30D`)**: unified KPI strip (requests, tokens / reference API cost, cache hit & cache savings, average speed), activity rhythm bar chart (defaults to and resets to the highest peak bar on pointer leave), and model distribution.
  - **Display Unit Switcher**: instant client-side switch between `M/B`, Chinese `万/亿`, reference USD (`$`), and reference CNY (`¥`) based on per-model public API pricing rates.
  - **Session Inspector**: live context window usage bar (`Cached` + `Fresh` + `Last out` + `Free`), Apple-style `tok/s` speedometer dial, 1:1 pixel-accurate scrubbing trajectory chart (`Context` / `Speed` + `Cache %`), and integrated heaviest-session quick switcher.
- Redesigned the panel UI with refined Ceramic Light / Obsidian Dark themes, sliding segmented tabs, progressive disclosure for background model settings, responsive 420px sidebar layout, and unified motion tokens with full `prefers-reduced-motion` and high-contrast support.
- Hardened transcript scanning with per-segment `lstat` symlink rejection, `O_NOFOLLOW` + inode checks, 15 MiB file limits, top-80 window caps, and strict CSP compliance.

## [0.4.0] - 2026-12-10

- Added native Windows 10/11 launch and installation alongside macOS and Linux. MCP and hooks start with Node, with Node 22+ discovery for older bootstrap runtimes and the existing POSIX launchers available for manual use.
- Kept Stop asynchronous. Windows child processes use hidden windows and Codex/DSH prompts still go over stdin. Local provider discovery understands Windows PATH, PATHEXT, native executables, and common npm launchers.
- Added host-specific bridge commands for path quoting and the active data directory. Windows supports read-only history through built-in SQLite and retries transient file contention during atomic updates.
- Added PowerShell 5.1/7 install and uninstall scripts, junction fallback, protected source directories, and opt-in data removal. Both release formats include the native launchers and installers.
- Expanded cross-platform tests for launch, quoting, provider discovery, installation, and packaging. Updated both READMEs and added the Awesome Antigravity Plugins badge.

## [0.3.2] - 2026-12-09

- Fixed first-time background naming when Antigravity adds its own title during model generation. The plugin records the host title for restoration and preserves current annotations, manual edits, and competing formatted titles.

## [0.3.1] - 2026-12-09

- Fixed first titles waiting for `/goal` continuations and long-running background tasks to become idle. Dynamic retitling still waits for idle.
- Added asynchronous background first-title attempts from PreInvocation, with a per-conversation cooldown and Stop recovery. Zero-config keeps using MCP.
- Used the task text after slash-mode and skill prefixes for title suggestions and skipped bare commands and session controls.
- Preserved title locks in large state files and kept nested sessions and synthetic inputs out of automatic naming and worker history.
- Serialized concurrent background evaluations and deduplicated automatic writes across background and MCP without treating a native first title as a manual edit.

## [0.3.0] - 2026-12-09

- Added a bilingual English and Simplified Chinese panel with automatic language detection and a top-bar switch that preserves drafts and selections.
- Localized write-connection, SQLite index, provider, and history diagnostics.
- Added Marketplace publisher metadata and English starter prompts.
- Made English the primary README and included both language editions in the release archives.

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
