---
name: session-title
description: Rename an Antigravity conversation, manage Session Title policies and background models, or preview, apply, and undo a history title batch.
---

# Session Title

Call `open_session_title_panel` with `{}` to open the panel. Call
`get_title_status` to check the target conversation ID, title, lock, settings,
and language-server connection.

For an explicitly requested manual rename, call `set_session_title` with a
specific theme in the user's language, one supported type, and `force: true`.
The types are feature, design, fix, optimize, release, explore, docs, and
research. An existing lock must be explicitly unlocked in the panel first.
A manual rename pins the title.

In Session Title v0.3.0, use **Policy & Switches** / **策略与开关** to change `enabled`, `autoTitle`, `dynamicRetitle`,
`dynamicHistoryRetitle`, and `lockUserEditedTitle`. Choose `zero-config` for
main-conversation naming or `background` for the detached worker. Configure a
base URL, model, and API key environment variable for OpenAI-compatible
providers. For Antigravity CLI, Codex CLI, and DSH CLI, use an installed
authenticated CLI and optionally select a model. Use the CLI helper to persist
a key from stdin. Do not ask users to paste credentials into chat.

For manual cleanup, enable the plugin and open **History Cleanup** / **整理历史会话**. The
`dynamicHistoryRetitle` switch controls automatic naming of resumed history
and can stay off during manual preview and cleanup. Choose a scope and click
**Generate suggestions** / **生成改名建议**. Review and edit the proposals, then click **Apply selected** / **应用选中**.
Use **Undo last batch** / **撤销上次批量** to review and confirm undo. Leave locked titles alone.

If MCP is unavailable or returns `LS_ENV_MISSING`, run the installed plugin
helper `bin/agy-title-cli.mjs` via `run_command` where Antigravity’s environment
is present. Select its `--data-dir` when `PLUGIN_DATA` is absent, and pass
`--conversation-id` if the command needs a target. Run `--help` to see syntax
for `--status`, `--set`, `--get-settings`, `--set-settings`,
`--preview-history`, `--apply-history`, and `--rollback`. An explicit
`--cache-ls` refreshes a short-lived, verified MCP bridge.
