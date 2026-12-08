# Session Title

Session Title gives Antigravity conversations concise, structured names such as
`🐛 修复｜搜索缓存失效` and `📝 Docs｜Pagination guide`. Use the panel to review
suggestions, protect a title, apply a batch, or undo the latest batch.

## Install

Use Node.js 22 or newer and a host with plugin support. The Bash launchers look
for Node on `PATH`, in common system locations, and in Volta, fnm, asdf, mise,
or nvm installations.
Antigravity App 2.34.0 or newer supports the interactive panel. Text clients can
use MCP tools and the command-line helper.

From a release directory containing `dist/`:

```sh
agy plugin validate . --strict
agy plugin install .
```

In the desktop App you can also install the directory under **Customizations →
Installed → Install from local directory**. For a local development symlink,
run the following from a built checkout. Restart or reload plugins in the host
after adding the link.

```sh
mkdir -p "$HOME/.gemini/config/plugins"
ln -s "$PWD" "$HOME/.gemini/config/plugins/agy-session-title"
```

Open **Session Title** from the App’s Plugins menu, or ask the agent to call
`open_session_title_panel`. Side-pane and full-page entrypoints both use the
same settings. CLI and App profiles can have separate plugin data directories.

## Modes and switches

| Setting | Default | Behavior |
| --- | --- | --- |
| `enabled` | On | Enables automatic naming and history organization. Manual rename and batch undo are still available. |
| `mode` | `zero-config` | The main conversation agent proposes titles through MCP without an additional model account. The Stop hook returns immediately. |
| `autoTitle` | On | Names a new, unformatted conversation when its transcript contains the first human turn. |
| `dynamicRetitle` | Off | When enabled, reassesses the title of a tracked conversation after a material topic change. By default, a new conversation is titled once on its first turn. |
| `dynamicHistoryRetitle` | Off | Permits automatic renaming of resumed older sessions and independently allows further retitling of tracked history. Manual history preview and batch organization remain available independently. |
| `lockUserEditedTitle` | On | Locks a tracked title if its annotation is replaced by a user title. |
| `locale` | `auto` | Chooses Chinese labels for Chinese or Japanese messages and English labels for English or Russian messages. The theme follows the user's message language. `zh` and `en` override the label. |
| `maxBytes` | 80 | Caps the complete UTF-8 title. Accepts 24–80 bytes. |

In `background` mode, the Stop hook starts a detached worker for eligible
events. A small shell launcher acknowledges Stop before starting Node, so Node startup stays off the host's synchronous path.
The panel offers two ways to configure a model.

- **本机 CLI 工具** automatically detects `agy`, `codex`, and `dsh`. Use an
  installed and authenticated CLI with its local defaults, or pick a model and
  reasoning level. **刷新模型** probes Antigravity CLI models. DSH uses its
  read-only headless profile and applies overrides through a temporary patch.
- **通用 API 接入** works without those CLIs. Choose OpenAI-compatible,
  Anthropic Messages, or native Gemini, then select a vendor preset or enter a
  custom Base URL. **拉取可用模型** combines the endpoint's model list with the
  preset recommendations. For Vertex Express, enter the model ID and use
  **测试连接**. Loopback Ollama and LM Studio can run without a key.

Use **测试连接** to try an unsaved configuration. Base URLs accept HTTPS and
loopback HTTP. Keep the service path (for example, `/v1` or `/anthropic`) in the
Base URL.
Enter an API key or its environment variable name in the panel, or pipe a key from a credential manager into the CLI:

```sh
your-secret-command | bin/agy-title-cli.mjs --set-settings '{}' --api-key-stdin
```

The key file is restricted to mode `0600` and its configured provider endpoint.
Changing the preset URL in the panel clears the draft key and its environment
variable name. A previously saved key is available only on its bound endpoint.
The panel and MCP results only report `hasApiKey`; clearing the saved key does
not remove a key supplied by the environment. Testing sends a sample message to
the selected provider but does not change settings or conversation state. Background and model-assisted
preview send the relevant human messages to the provider you select. When a
provider cannot name a new conversation, the worker can use a suggestion labeled
`heuristic`. An existing structured title stays in place if the background
model cannot assess a topic change. Check `--status` for the latest worker code.

## Connections and CLI fallback

Writing titles requires an active Antigravity language server and the
`ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` environment variables.
`get_title_status` and `--status` diagnose missing credentials as
`LS_ENV_MISSING`. The panel can still show a read-only history snapshot when
the local conversation index is available.

If MCP lacks the host's variables, run the helper through Antigravity's
`run_command` in an environment that has them. Use the installed plugin's
`PLUGIN_DATA` or specify the plugin data directory so the CLI, App, and hook
share state. Use `--surface cli` to select the standard CLI profile paths when
running the helper from a separate shell.

```sh
bin/agy-title-cli.mjs --status --conversation-id YOUR_ID
bin/agy-title-cli.mjs --set --conversation-id YOUR_ID --type fix --theme "Search cache" --force
bin/agy-title-cli.mjs --cache-ls
```

`ANTIGRAVITY_CONVERSATION_ID`, when available, supplies the default ID.
`--cache-ls` is optional and explicit. After a live list request succeeds, it
caches the credentials for up to 12 hours in a mode-`0600` file. Never share that
file. Rejected or unreachable cached credentials are removed; an expired session or restarted language server can require a refresh. When supported by the host, the panel can request this connection in the current conversation and then recheck it.
A forced manual rename pins the new title. Explicitly unlock an existing
locked title in the panel before renaming it.

## History preview and recovery

Open **整理历史会话**. Select the scope, generate suggestions, review the automatically selected changed titles, and apply them.
The panel previews up to 50 recent top-level conversations. The optional
model preview processes eligible rows in pages of eight and labels heuristic suggestions
when a model call fails. The local-rule preview is a quick extraction and may be less concise.

The plugin records a snapshot before sending each batch write. Review
per-row successes or failures in the panel. **撤销上次批量改名** restores eligible
titles from the latest batch and preserves subsequent title edits or locks.

Use **全部未锁定** to find a renamed session and click **恢复上个标题** in its
action column. Each click steps back one title, up to five saved titles per
session. Restoring a native title clears the custom title so Antigravity can
display its own title again. The action requires a connected write channel.
To restore a locked session, find it under **已锁定** and unlock it first.

```sh
bin/agy-title-cli.mjs --get-settings
bin/agy-title-cli.mjs --set-settings '{"dynamicHistoryRetitle":true}'
bin/agy-title-cli.mjs --preview-history --filter unformatted
bin/agy-title-cli.mjs --apply-history reviewed-titles.json
bin/agy-title-cli.mjs --rollback
```

`reviewed-titles.json` contains an array such as:

```json
[
  {
    "conversationId": "YOUR_ID",
    "expectedTitle": "Previous title",
    "title": "📝 Docs｜Pagination guide"
  }
]
```

## Develop and release

```sh
npm ci
npm run build
npm test
agy plugin validate . --strict
```

Both the standalone UI and four Node entrypoints are bundled with esbuild.
Ship `dist/`, the three root Antigravity JSON files, `bin/`, `assets/`,
`rules/`, `skills/`, `README.md`, and `LICENSE` together. Runtime packages
need Node and Bash. SQLite history uses Node's read-only SQLite API or the
`sqlite3` executable if the built-in module is unavailable.

The project is MIT licensed. Third-party licenses for the generated code are
included in `dist/`. The title behavior follows the public
[DSH Codex UI title engine](https://github.com/MichengAI/dsh-codex-ui/blob/main/src/session-title.ts)
and the [DSH all-prompts retitle policy](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/session-title-all-prompts-llm/src/index.ts).
For host behavior, see [Antigravity plugin authoring](https://antigravity.google/docs/build-plugins/)
and [MCP Apps](https://antigravity.google/docs/mcp-apps/).
