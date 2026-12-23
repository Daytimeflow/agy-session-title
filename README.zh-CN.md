<p align="center">
  <img src="assets/logo.svg" width="80" alt="Session Title logo"><br>
</p>
<h1 align="center">Session Title</h1>
<p align="center">零配置为 Antigravity 对话起名，手动改名自动锁定，历史会话支持批量预览与撤销。<br>内置可开关的账户配额双环、上下文占用、生成速率（<code>tok/s</code>）与多单位用量监控。</p>
<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>
<p align="center">
  <a href="https://github.com/Daytimeflow/agy-session-title/releases"><img src="https://img.shields.io/github/v/release/Daytimeflow/agy-session-title?style=flat-square&amp;label=Release" alt="Release"></a>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square" alt="Platform: macOS | Linux | Windows">
  <img src="https://img.shields.io/badge/Node.js-22%2B-green?style=flat-square" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="License: MIT">
</p>

[![Mentioned in Awesome Antigravity Plugins](https://img.shields.io/badge/Awesome-Antigravity%20Plugins-6366f1?style=flat-square&logo=google&logoColor=white)](https://github.com/biTQ-m/awesome-antigravity-plugins)

<p align="center"><a href="#它解决什么问题">解决什么问题</a> · <a href="#怎么装最省事的办法">怎么装</a> · <a href="#上下文与用量监控">上下文与用量监控</a> · <a href="#两种命名模式与核心能力">核心能力</a> · <a href="#适合谁--不适合谁">适合 / 不适合</a> · <a href="#常见问题">常见问题</a> · <a href="#-关于">关于</a></p>
<p align="center"><img src="assets/hero-promo-zh.png" alt="Session Title 整理前与自动命名后对比" width="100%"></p>

## 它解决什么问题？

每天开很多 Antigravity 对话，过几天再找，标题往往说不清当时在做什么。Session Title 帮你把会话整理成容易辨认的名字，比如 `🐛 修复｜搜索缓存失效`。

- **零配置开箱**：默认由当前对话的助手提议标题，不需要另配模型账号。
- **后台异步**：可选独立模型模式，PreInvocation 和 Stop 可异步派发首次命名，实际耗时取决于模型和连接。
- **手改自动锁定**：检测已跟踪标题被手动修改后保护它；每个会话最多可逐步恢复之前的 5 个标题。
- **中英双语面板**：默认跟随宿主语言，支持在顶栏一键切换简体中文和英文，会话标题语言保持原设置。
- **历史批量整理**：先预览和选择，再应用；可以撤销上一次批量改名。
- **上下文与用量监控（可开关）**：内置实时账户配额双环、24 小时 / 近 7 天 / 近 30 天用量总览（支持一键切换 `M/B`、`万/亿`、参考 `$ 美元`、`¥ 人民币`）、单会话上下文水位与真实生成速率（`tok/s`）。纯官方通道本地只读，不改宿主程序、不注入进程。

## 怎么装？（最省事的办法）

支持 **Windows 10/11、macOS 和 Linux**，需要 **Node.js 22+**，并确保 Antigravity 的 PATH 中有 `node`。如果宿主先找到旧版 Node，启动器会继续寻找可用版本。Antigravity App **2.34.0+** 支持交互面板，纯文本客户端可用 MCP 工具或 CLI。Windows 可直接用 PowerShell 安装与运行。

### 方式 A：下载 Release 压缩包（推荐）

从 [v0.5.0 Releases](https://github.com/Daytimeflow/agy-session-title/releases/tag/v0.5.0) 下载 `agy-session-title-v0.5.0.zip` 或 `agy-session-title-v0.5.0.tar.gz` 及对应的 `.sha256`，校验后解压，在解压目录运行：

```sh
./scripts/install.sh
```

发行包已包含运行文件，不需要 `npm install`。如果有 `agy` CLI，脚本会先严格校验再安装；否则复制到 `~/.gemini/config/plugins/agy-session-title`，之后重载插件或重启 App。也可以在 App 的 **Customizations → Installed → Install from local directory** 中直接选择解压目录。

**Windows（PowerShell 5.1 或 7）**

在解压目录运行下面两行。使用 PowerShell 7 时，可以把 `powershell.exe` 换成 `pwsh`。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
node .\bin\agy-title-cli.mjs --help
```

安装脚本检测到 `agy` 时会先运行严格校验，再由 `agy plugin install` 安装。否则复制到 `%USERPROFILE%\.gemini\config\plugins\agy-session-title`。可用 `-Dir <路径>` 指定安装位置，或用 `-Symlink` 链接源码目录（软链权限不足时尝试 Junction）。从源码安装可用 `-Rebuild` 强制重建。

### 方式 B：克隆源码

```sh
git clone https://github.com/Daytimeflow/agy-session-title.git && cd agy-session-title && ./scripts/install.sh
```

开发时可用 `./scripts/install.sh --symlink` 链接工作目录，方便随 `git pull` 更新；源码变更涉及构建产物时仍需重新构建。目标目录已存在时，手动安装不会覆盖它。

### 首次使用：怎么触发，怎么看是否跑通？

1. 在 App 的 Plugins 菜单打开 **Session Title**，或请助手调用 `open_session_title_panel`。
2. 新开一个对话并发送具体问题，观察会话标题是否变为类似 `🐛 修复｜搜索缓存失效` 的格式。默认模式依赖对话助手执行命名；并非每次请求都保证成功。
3. 在插件目录运行 `node bin/agy-title-cli.mjs --status` 查看连接与工作状态。需要指定会话时加 `--conversation-id YOUR_ID`；在独立终端使用 CLI 配置时可加 `--surface cli`。App 和 CLI 可能使用不同数据目录。

<details>
<summary><strong>更新、卸载、CLI 诊断与本地开发</strong></summary>

更新时下载并解压新发行包后重新安装；若手动安装目标已存在，先卸载旧插件再安装。符号链接安装可更新工作目录并在需要时重新构建；重载插件或重启 App。

```sh
./scripts/uninstall.sh              # 保留设置、回退记录和缓存凭据
./scripts/uninstall.sh --purge-data # 同时删除标准 App / CLI 插件数据
```

Windows PowerShell 卸载默认保留设置、回滚记录和缓存凭据。自定义安装使用 `-Dir <路径>`。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -PurgeData
```

卸载脚本只移除本插件的符号链接或带安装标记的副本。通过 Antigravity 原生方式安装且没有标记的旧版本，可从 App 的已安装插件列表卸载，或运行 `agy plugin uninstall agy-session-title`。

`--purge-data` 或 `-PurgeData` 删除 `~/.gemini/antigravity/plugin_data/agy-session-title` 和 `~/.gemini/antigravity-cli/plugin_data/agy-session-title`，其中包括设置、状态、回退记录、桥接缓存和保存的 API 密钥；自定义数据路径及环境变量中的密钥不受影响。自定义安装路径使用 `--dir PATH`。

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

`--cache-ls` 须在拥有 LS 环境变量的活动 Antigravity 会话中运行，例如由助手通过 `run_command` 执行。应用前检查预览，并把选中的项目写入 JSON；`expectedTitle` 用于避免覆盖之后的修改：

```json
[{"conversationId":"YOUR_ID","expectedTitle":"旧标题","title":"🐛 修复｜搜索缓存失效"}]
```

本地开发与检查：

```sh
npm ci
npm run build
npm test
agy plugin validate . --strict
npm run package:release
agy plugin validate release/agy-session-title-v0.5.0.zip --strict
```

</details>

## 上下文与用量监控

打开面板顶部的「**上下文与用量**」标签即可使用（不需要时可在「策略与开关」里随时关闭）。界面按由全局到细节分成三层：

1. **账户配额（实时）**：通过本机 `agy usage --json` 读取 7 天（外环）与 5 小时（内环）余量、消耗节奏评估和重置倒计时，不受下方时间窗口影响。
2. **用量总览（`24 小时` / `近 7 天` / `近 30 天`）**：右上角提供 4 档单位切换（`M/B`、`万/亿`、`$ 美元`、`¥ 人民币`），统一展示请求数、总 Token 或公开 API 参考等效费用（同步算清缓存省了多少钱）、自动高亮峰值的活跃节奏柱图，以及各模型用量分布。
3. **单会话洞察**：查看任意会话的上下文构成（缓存命中 / 新增输入 / 末步输出 / 剩余窗口）、`tok/s` 速率仪表盘、支持跟手拖动的逐轮走势曲线（可切上下文或速率），并可在卡片底部的高上下文排行里一键切换会话。

<p align="center"><img src="assets/monitor-panel-zh.png" alt="Session Title 上下文与用量监控界面截图，展示账户配额双环、多单位用量总览与单会话洞察" width="92%"></p>

## 两种命名模式与核心能力

- **`zero-config`（默认）**：当前对话助手通过 MCP 提议标题，无需额外模型账号；Stop hook 立即返回。
- **`background`**：独立后台进程可在首轮执行期间命名，已有标题后的动态改名等待会话空闲。面板可自动探测本机 `agy`、`codex`、`dsh` CLI，使用已安装且已登录的工具；也可配置 OpenAI 兼容、Anthropic Messages、Gemini API，或本机 Ollama / LM Studio。API 地址允许 HTTPS 或回环 HTTP；本机 Ollama 和 LM Studio 可不填密钥。

| 设置 | 默认 | 作用 |
| --- | --- | --- |
| `enabled` | 开 | 控制自动命名和历史整理；手动改名与批量撤销仍可用。 |
| `mode` | `zero-config` | 选择当前助手或独立后台模型。 |
| `autoTitle` | 开 | 新的未格式化会话在首条用户消息后命名。 |
| `dynamicRetitle` | 关 | 已跟踪会话主题明显变化时重新判断标题。 |
| `dynamicHistoryRetitle` | 关 | 允许续聊旧会话时自动补名或改名，也允许已跟踪历史会话继续改名；手动历史预览与它独立，仍需 `enabled` 开启。 |
| `lockUserEditedTitle` | 开 | 检测已跟踪标题被手动替换后锁定。 |
| `monitorEnabled` | 开 | 控制「上下文与用量」标签显隐；关闭后不扫描本地日志，也不执行 `agy usage`。 |
| `locale` | `auto` | 中文或日文消息用中文标签，英文或俄文用英文标签；可指定 `zh` / `en`。主题跟随消息语言。 |
| `maxBytes` | `80` | 整个标题的 UTF-8 字节上限，可设 24–80。 |

标题格式为「表情 类型｜主题」：

| 类型 | 中文示例 | English example |
| --- | --- | --- |
| `feature` | ✨ 功能｜添加搜索 | ✨ Feature｜Add search |
| `design` | 🎨 设计｜设置页面 | 🎨 Design｜Settings page |
| `fix` | 🐛 修复｜缓存失效 | 🐛 Fix｜Cache expiry |
| `optimize` | ⚡ 优化｜查询速度 | ⚡ Optimize｜Query speed |
| `release` | 🚀 发布｜部署清单 | 🚀 Release｜Deployment checklist |
| `explore` | 🔍 探索｜插件接口 | 🔍 Explore｜Plugin API |
| `docs` | 📝 文档｜安装指南 | 📝 Docs｜Install guide |
| `research` | 🔬 研究｜索引方案 | 🔬 Research｜Index options |

面板最多预览近期 50 个顶层会话，可选本地规则或模型建议；模型失败时可能标记为 `heuristic`。应用前会保存批次快照；撤销时保留之后被修改或锁定的标题。单会话可在「全部未锁定」中逐次恢复上个标题；锁定会话需先解锁，写入需要连接。

<details>
<summary><strong>连接桥接、隐私与安全边界</strong></summary>

写标题需要活动的 Antigravity language server，以及 `ANTIGRAVITY_LS_ADDRESS` 和 `ANTIGRAVITY_CSRF_TOKEN`。成功执行 `--cache-ls` 后，凭据缓存在插件数据目录的 `ls_bridge.json`（代码中的实际文件名），在 macOS/Linux 上权限为 `0600`，在 Windows 上沿用插件数据目录的访问权限，有效期最长 7 天。失效、被拒或不可达时，PreInvocation hook 可提示通过活动会话续接；同一会话提示有 5 分钟冷却。不要分享缓存文件。

保存的 API Key 放在 `secrets.json`，并绑定配置的 endpoint。该文件在 macOS/Linux 上权限为 `0600`，在 Windows 上继承插件数据目录的访问权限。改地址后旧密钥不会发送到新 endpoint。面板只显示是否存在密钥。Base URL 须保留服务路径，如 `/v1`；可以在面板测试未保存的配置，测试会向所选服务发送示例消息。

首次模型命名发送首条用户消息（最多 4096 UTF-8 字节）；动态改名发送当前标题与首条及最近的用户消息（最多 8 条，每条最多 1400 字节）。模型辅助的历史预览也会发送相关用户消息给所选模型。`codex` 和 `dsh` 通过 stdin 接收 prompt；受当前 CLI 协议限制，`agy` 通过 `-p` 参数传递，可能被本机进程信息观察到。使用外部服务前请自行判断消息内容是否适合发送。

「一键连接写入」仅在宿主支持发送消息的对话视图中显示。从 Plugins 菜单打开独立全局面板时，可回到活动对话发一条消息触发自动续桥，或在该会话运行 `node bin/agy-title-cli.mjs --cache-ls`。面板会自动重检，也可点击「重新检测」。LS 不通时，若本地 `conversation_summaries.db` 可读，面板仍可能展示只读快照；索引缺失、无权限、不兼容或不可读会分别提示。历史索引用 Node 内置只读 SQLite。建议使用最新的 Node 22 补丁版本，早期 Node 22 若无法加载 `node:sqlite`，则尝试外部 `sqlite3`。写入和恢复仍需连接。

可选的「上下文与用量监控」仅在本地只读扫描 `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`（逐级 `lstat` 与 `O_NOFOLLOW` 拒绝软链，单文件上限 15 MiB、窗口扫描上限 80 条会话），并通过本机 `agy usage --json` 读取账户余量（45 秒缓存）。不修改 Antigravity 程序文件、不开启调试端口注入、不向任何外部服务器上报遥测。切换 `$ 美元` / `¥ 人民币` 显示的金额按各模型公开 API 参考单价本地估算，仅作消耗与缓存节省参考，并非实际订阅账单。

</details>

## 适合谁 / 不适合谁

**适合**每天在 Antigravity 开多个编程会话、希望找回旧对话并自己确认批量改名的人。

**不适合**离开 Antigravity 独立管理所有聊天记录，或不愿将相关用户消息发送给所选后台模型的人；后者可以使用默认模式和本地规则预览。

## 常见问题

**一定要配置 API Key 吗？** 不用。默认 `zero-config` 使用当前助手；后台模式才需要可用的本机 CLI 或模型 API，本机 Ollama / LM Studio 可免密钥。

**为什么新对话没改名？** 确认插件已启用、会话有实际用户消息、助手完成了命名，以及 LS 写入已连接；查看 `--status`。后台模型失败时可能使用本地规则建议。

**手动改名会被覆盖吗？** 默认会检测已跟踪标题的手动替换并锁定；可在面板解锁。未被跟踪的标题不应视为已有自动锁定保障。

**历史整理会立刻改名吗？** 不会。先预览、选择，再应用；最多预览 50 个近期顶层会话。撤销上次批次时会保护之后的修改或锁定。

**面板显示断连怎么办？** 在支持发送消息的对话视图点击「一键连接写入」。如果使用 Plugins 菜单中的独立全局面板，回到活动对话发一条消息，或在该会话运行 `node bin/agy-title-cli.mjs --cache-ls`。

**卸载会删对话和设置吗？** 默认删除插件并保留设置、回退记录和缓存凭据；`--purge-data` 或 `-PurgeData` 删除上面列出的标准插件数据目录，不删除 Antigravity 对话数据库。

**切换美元 / 人民币后显示的费用是真实账单吗？** 不是。它按各模型家族公开 API 参考单价（新增输入、缓存命中、输出）在本地换算，用来直观感受消耗量级和 prompt cache 省下的等效费用，实际扣费仍以你的 Antigravity 订阅和账户配额为准。

**不需要监控功能可以关掉吗？** 可以。在「策略与开关」关闭「上下文与用量监控」，标签页会立刻隐藏，且后台不再扫描日志或调用 `agy usage`。

**遇到问题去哪反馈？** 请在 [Issues](https://github.com/Daytimeflow/agy-session-title/issues) 提供系统、Node 版本和脱敏后的错误信息，不要上传密钥或桥接缓存。

## 🌟 关于

我是 Daytimeflow，喜欢把日常开发中反复遇到的小麻烦做成顺手的开源工具。如果它帮到了你，欢迎点个 Star。

[更多我的开源工具 → Daytimeflow](https://github.com/Daytimeflow) · [MIT 许可证](LICENSE)

感谢上游参考：[DSH title engine](https://github.com/MichengAI/dsh-codex-ui/blob/main/src/session-title.ts)、[DSH all-prompts policy](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/session-title-all-prompts-llm/src/index.ts)、[Antigravity plugin 文档](https://antigravity.google/docs/build-plugins/) 和 [MCP Apps 文档](https://antigravity.google/docs/mcp-apps/)。

<!-- 发布小红书/公众号讲解后在此补充真实社媒链接 -->
