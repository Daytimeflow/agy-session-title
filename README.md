<p align="center"><img src="assets/logo.svg" width="80" alt="Session Title logo"><br></p>
<h1 align="center">Session Title</h1>
<p align="center">Name Antigravity conversations automatically, protect manual edits, and clean up history with undo.<br>Built-in live account quota rings, session context window, generation speed (<code>tok/s</code>), and token/cost analytics.</p>
<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>
<p align="center">
  <a href="https://github.com/Daytimeflow/agy-session-title/releases"><img src="https://img.shields.io/github/v/release/Daytimeflow/agy-session-title?style=flat-square&amp;label=Release" alt="Release"></a>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square" alt="Platform: macOS | Linux | Windows">
  <img src="https://img.shields.io/badge/Node.js-22%2B-green?style=flat-square" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="License: MIT">
</p>

[![Mentioned in Awesome Antigravity Plugins](https://img.shields.io/badge/Awesome-Antigravity%20Plugins-6366f1?style=flat-square&logo=google&logoColor=white)](https://github.com/biTQ-m/awesome-antigravity-plugins)

<p align="center"><a href="#what-problem-does-it-solve">The problem</a> · <a href="#installation">Installation</a> · <a href="#context--usage-monitor">Monitor</a> · <a href="#naming-modes-and-features">Features</a> · <a href="#who-is-it-for">Who it's for</a> · <a href="#faq">FAQ</a> · <a href="#-about">About</a></p>
<p align="center"><img src="assets/hero-promo.png" alt="Session Title before and after automatic naming" width="100%"></p>

## What problem does it solve?

After a few days of coding in Antigravity, a long list of conversations can be hard to navigate. Session Title gives them recognizable names such as `🐛 Fix｜Search cache expiry`.

- **Works out of the box**: by default, the current conversation assistant proposes a title; no separate model account is needed.
- **Asynchronous background option**: PreInvocation and Stop can dispatch a separate worker for the first title. Actual timing depends on the model and connection.
- **Manual edits are protected**: a detected manual change to a tracked title locks it. You can step back through up to five previous titles per conversation.
- **Bilingual English and Simplified Chinese panel**. The panel follows your host language by default, and you can switch languages from the top bar without changing the title language.
- **Organize history in batches**: preview and select suggestions before applying them, then undo the most recent batch if needed.
- **Built-in Context & Usage Monitor (toggleable)**: inspect live 5-hour / weekly account quota rings, 24H / 7D / 30D token usage and reference API cost (`M/B`, `万/亿`, `USD`, `CNY`), active session context pressure, and real generation speed (`tok/s`) — 100% local and read-only, with zero binary patching or host injection.

## Installation

Session Title supports **Windows 10/11, macOS, and Linux**. Install **Node.js 22+** and make sure Antigravity can find `node` on PATH. If Antigravity starts an older Node, the launcher checks other installed versions. Antigravity App **2.34.0+** supports the interactive panel. Text clients can use the MCP tools or CLI.

### Option A: Release archive (recommended)

Download `agy-session-title-v0.5.0.zip` or `agy-session-title-v0.5.0.tar.gz` and its matching `.sha256` from [v0.5.0 Releases](https://github.com/Daytimeflow/agy-session-title/releases/tag/v0.5.0). Verify and extract the archive, then run from the extracted directory:

```sh
./scripts/install.sh
```

The archive contains the runtime bundles; no `npm install` is needed. If the `agy` CLI is available, the script validates the plugin strictly and installs it. Otherwise it copies files to `~/.gemini/config/plugins/agy-session-title`; reload plugins or restart the App afterward. You can also choose the extracted directory in **Customizations → Installed → Install from local directory** in the App.

**Windows (PowerShell 5.1 or 7)**

Run these commands from the extracted directory. PowerShell 7 users can substitute `pwsh` for `powershell.exe`.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
node .\bin\agy-title-cli.mjs --help
```

If `agy` is available, the script validates the plugin and installs it using `agy plugin install`. Otherwise it copies the plugin to `%USERPROFILE%\.gemini\config\plugins\agy-session-title`. Use `-Dir <path>` to choose another directory, `-Symlink` to link to the checkout (with a junction fallback), and `-Rebuild` to rebuild from source.

### Option B: Clone the source

```sh
git clone https://github.com/Daytimeflow/agy-session-title.git && cd agy-session-title && ./scripts/install.sh
```

For development, `./scripts/install.sh --symlink` links the checkout so it can follow `git pull`; rebuild when source changes affect generated bundles. Manual installation does not overwrite an existing destination.

### First use: trigger a title and check the result

1. Open **Session Title** from the App's Plugins menu, or ask the assistant to call `open_session_title_panel`.
2. Start a new conversation and send a specific request. Look for a title such as `🐛 Fix｜Search cache expiry`. The default mode relies on the conversation assistant to perform the naming, so success is not guaranteed on every request.
3. Run `node bin/agy-title-cli.mjs --status` from the plugin directory to inspect connection and worker status. Add `--conversation-id YOUR_ID` when needed, or `--surface cli` for the CLI profile in a separate shell. App and CLI profiles can use different data directories.

<details>
<summary><strong>Updates, uninstall, CLI diagnostics, and local development</strong></summary>

To update, download and extract the new release and install it again. If a manual installation destination already exists, uninstall the old plugin first. For a symlink installation, update the checkout and rebuild if necessary. Reload plugins or restart the App.

```sh
./scripts/uninstall.sh              # keep settings, rollback records, and cached credentials
./scripts/uninstall.sh --purge-data # also delete standard App and CLI plugin data
```

Uninstall from Windows PowerShell. The first command keeps settings, rollback records, and cached credentials. Use `-Dir <path>` for a custom installation.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -PurgeData
```

The uninstall scripts remove Session Title symlinks, Windows junctions, and copies with the install marker. For older unmarked installations made through Antigravity, uninstall from the App's installed plugins list or run `agy plugin uninstall agy-session-title`.

`--purge-data` / `-PurgeData` removes `~/.gemini/antigravity/plugin_data/agy-session-title` and `~/.gemini/antigravity-cli/plugin_data/agy-session-title`, including settings, state, rollback records, bridge cache, and saved API keys. Custom data paths and keys in environment variables are preserved. Use `--dir PATH` for a custom installation path.

```sh
node bin/agy-title-cli.mjs --status
node bin/agy-title-cli.mjs --get-settings
node bin/agy-title-cli.mjs --set-settings '{"dynamicHistoryRetitle":true}'
your-secret-command | node bin/agy-title-cli.mjs --set-settings '{}' --api-key-stdin
node bin/agy-title-cli.mjs --cache-ls
node bin/agy-title-cli.mjs --preview-history --filter unformatted
node bin/agy-title-cli.mjs --apply-history reviewed-titles.json
node bin/agy-title-cli.mjs --rollback
```

Run `--cache-ls` in an active Antigravity session that has the LS environment variables, for example through the assistant's `run_command`. Review the preview and put selected items in JSON before applying. `expectedTitle` helps avoid overwriting subsequent changes:

```json
[{"conversationId":"YOUR_ID","expectedTitle":"Old title","title":"🐛 Fix｜Search cache expiry"}]
```

For local development and checks:

```sh
npm ci
npm run build
npm test
agy plugin validate . --strict
npm run package:release
agy plugin validate release/agy-session-title-v0.5.0.zip --strict
```

</details>

## Context & Usage Monitor

Open the **Context & Usage** tab in the panel (can be toggled on or off anytime via **Policy & Switches → Context & usage monitor**). It is organized into three clear layers:

1. **Account Quota (Live)**: concentric dual-ring gauges (`7D` weekly outer ring + `5H` inner ring) with pacing indicators and reset countdowns read from `agy usage --json`.
2. **Usage Overview (`24H` / `7D` / `30D`)**: switch time windows and display units (`M/B`, Chinese `万/亿`, reference `USD`, or reference `CNY`) to view requests, total tokens or estimated public-API value (plus prompt-cache savings), peak-highlighted activity rhythm, and per-model breakdown.
3. **Session Inspector**: inspect any recent session's context window breakdown (`Cached` + `Fresh` + `Last out` + `Free`), generation speed (`tok/s`) dial, interactive turn-by-turn trajectory (`Context` or `Speed` overlaid with `Cache %`), and switch directly from the heaviest-context sessions shelf below.

<p align="center"><img src="assets/monitor-panel.png" alt="Session Title Context and Usage Monitor panel showing live quota rings, usage overview, and session inspector" width="92%"></p>

## Naming modes and features

- **`zero-config` (default)**: the current conversation assistant proposes a title through MCP, without a separate model account. The Stop hook returns immediately.
- **`background`**: a separate worker can name a conversation during the first turn. Dynamic retitling waits until the conversation is idle. The panel detects local `agy`, `codex`, and `dsh` CLIs; use an installed, authenticated tool. Alternatively, configure an OpenAI-compatible, Anthropic Messages, or Gemini API, or local Ollama / LM Studio. API URLs must use HTTPS or loopback HTTP; local Ollama and LM Studio can work without a key.

| Setting | Default | Behavior |
| --- | --- | --- |
| `enabled` | On | Controls automatic naming and history organization; manual rename and batch undo remain available. |
| `mode` | `zero-config` | Chooses the current assistant or an independent background model. |
| `autoTitle` | On | Names a new unformatted conversation after its first human message. |
| `dynamicRetitle` | Off | Reassesses a tracked title when the topic materially changes. |
| `dynamicHistoryRetitle` | Off | Allows automatic naming or renaming of resumed older conversations and further retitling of tracked history. Manual history preview is independent of this setting but still requires `enabled`. |
| `lockUserEditedTitle` | On | Locks a tracked title when a manual replacement is detected. |
| `monitorEnabled` | On | Shows or hides the Context & Usage Monitor tab; when off, telemetry scanning and `agy usage` checks are skipped completely. |
| `locale` | `auto` | Uses Chinese labels for Chinese or Japanese messages and English labels for English or Russian messages; `zh` / `en` override the label. The theme follows the message language. |
| `maxBytes` | `80` | Maximum UTF-8 bytes for the entire title; accepts 24–80. |

Titles use the format “emoji Type｜Theme”:

| Type | Chinese example | English example |
| --- | --- | --- |
| `feature` | ✨ 功能｜添加搜索 | ✨ Feature｜Add search |
| `design` | 🎨 设计｜设置页面 | 🎨 Design｜Settings page |
| `fix` | 🐛 修复｜缓存失效 | 🐛 Fix｜Cache expiry |
| `optimize` | ⚡ 优化｜查询速度 | ⚡ Optimize｜Query speed |
| `release` | 🚀 发布｜部署清单 | 🚀 Release｜Deployment checklist |
| `explore` | 🔍 探索｜插件接口 | 🔍 Explore｜Plugin API |
| `docs` | 📝 文档｜安装指南 | 📝 Docs｜Install guide |
| `research` | 🔬 研究｜索引方案 | 🔬 Research｜Index options |

The panel previews up to 50 recent top-level conversations using local rules or model suggestions. A model failure may produce a suggestion marked `heuristic`. A batch snapshot is saved before applying changes; undo preserves later edits and locks. In **All unlocked**, you can restore previous titles one step at a time. Unlock a locked conversation first; restoring requires a write connection.

<details>
<summary><strong>Connection bridge, privacy, and security boundaries</strong></summary>

Writing titles requires an active Antigravity language server and `ANTIGRAVITY_LS_ADDRESS` plus `ANTIGRAVITY_CSRF_TOKEN`. A successful `--cache-ls` stores credentials in `ls_bridge.json` in the plugin data directory, with mode `0600` on macOS/Linux, inherited directory permissions on Windows, and a maximum lifetime of seven days. When the bridge is missing, expired, rejected, or unreachable, the PreInvocation hook can prompt for renewal through an active session; prompts for the same session have a five-minute cooldown. Do not share the cache file.

A saved API key is stored in `secrets.json` with mode `0600` on macOS/Linux or inherited directory permissions on Windows, and bound to the configured endpoint; an old saved key is not sent to a new endpoint. The panel only reports whether a key exists. Keep the service path, such as `/v1`, in the Base URL. You can test an unsaved configuration in the panel; the test sends a sample message to the selected service.

First-title generation sends the first human message, truncated to 4096 UTF-8 bytes. Dynamic retitling sends the current title and the first and most recent human messages, up to eight messages and 1400 bytes each. Model-assisted history preview also sends relevant human messages to the selected model. `codex` and `dsh` receive prompts over stdin; due to the current CLI protocol, `agy` receives its prompt via `-p`, which can be visible in local process information. Decide whether your message content is appropriate to send before using an external service.

The **Connect to edit titles** button appears only in conversation views where the host supports sending messages. If you opened the standalone global panel from the Plugins menu, send a message in an active conversation to trigger renewal, or run `node bin/agy-title-cli.mjs --cache-ls` in that session. The panel rechecks automatically, and **Recheck** checks on demand. If LS is unavailable but the local `conversation_summaries.db` is readable, the panel may still show a read-only snapshot. Missing, inaccessible, incompatible, and unreadable indexes are reported separately. The index uses Node's built-in read-only SQLite API. Use the latest Node 22 patch release for built-in SQLite. Older Node 22 releases that cannot load `node:sqlite` fall back to an installed `sqlite3` executable. Writing and restoring still require a connection.

The optional **Context & Usage Monitor** only reads local transcript logs under `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` (rejecting symlinks via per-segment `lstat` + `O_NOFOLLOW`, capping files at 15 MiB and scans at 80 sessions) and runs `agy usage --json` locally with a 45-second cache. It never patches Antigravity binaries, never uses remote debugging ports, and sends no telemetry data externally. USD / CNY figures are local estimates based on reference public API pricing per model family, not your actual subscription bill.

</details>

## Who is it for?

**A good fit** if you open many coding conversations in Antigravity, want to find them later, and prefer to review batch changes yourself.

**Not a good fit** if you need a standalone manager for all chat histories. If you do not want relevant messages sent to a selected background model, use the default mode and local-rule preview instead.

## FAQ

**Do I need an API key?** No. The default `zero-config` mode uses the current assistant. Background mode needs an available local CLI or model API; local Ollama / LM Studio can work without a key.

**Why wasn't a new conversation named?** Check that the plugin is enabled, the conversation contains a real human message, the assistant performed the naming, and the LS write connection is available. Inspect `--status`. A background model failure may fall back to a local-rule suggestion.

**Will a manual title be overwritten?** By default, a detected manual replacement of a tracked title is locked. You can unlock it in the panel. Do not assume an untracked title has already been automatically locked.

**Does history organization change titles immediately?** No. Preview, select, then apply. The preview covers up to 50 recent top-level conversations. Undoing the latest batch protects later edits and locks.

**What if the panel is disconnected?** Use **Connect to edit titles** in a conversation view that supports sending messages. From the standalone Plugins panel, return to an active conversation and send a message or run `node bin/agy-title-cli.mjs --cache-ls` there.

**Does uninstall delete conversations and settings?** By default it removes the plugin and keeps settings, rollback records, and cached credentials. `--purge-data` / `-PurgeData` removes the standard plugin data directories listed above, not the Antigravity conversation database.

**Are the USD / CNY cost figures my actual bill?** No. They are local reference estimates calculated from each model family's public API rates (`fresh input`, `cache read`, and `output`) to help visualize usage and prompt-cache savings. Antigravity subscription billing is governed by your plan and account quota.

**Can I turn off the Context & Usage Monitor?** Yes. Toggle **Context & usage monitor** off in **Policy & Switches**; the tab hides immediately and no local transcript scan or `agy usage` command runs.

**Where can I report a problem?** Open an [issue](https://github.com/Daytimeflow/agy-session-title/issues) with your OS, Node version, and sanitized error details. Do not upload keys or bridge caches.

## 🌟 About

I'm Daytimeflow. I make open-source tools for the small, recurring problems in everyday development. If this one helps, a Star is always welcome.

[More open-source tools → Daytimeflow](https://github.com/Daytimeflow) · [MIT License](LICENSE)

Thanks to the upstream references: [DSH title engine](https://github.com/MichengAI/dsh-codex-ui/blob/main/src/session-title.ts), [DSH all-prompts policy](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/session-title-all-prompts-llm/src/index.ts), [Antigravity plugin documentation](https://antigravity.google/docs/build-plugins/), and [MCP Apps documentation](https://antigravity.google/docs/mcp-apps/).

<!-- Add real social media links here after the articles or videos are published. -->
