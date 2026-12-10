const messages = {
  "brand": ["Session Title", "Session Title"],
  "connectionLoading": ["Connecting…", "正在连接"],
  "enabled": ["Enable plugin", "启用插件"],
  "connectToWrite": ["Connect to edit titles", "一键连接写入"],
  "recheck": ["Recheck", "重新检测"],
  "panelViews": ["Panel views", "面板视图"],
  "policyTab": ["Policy & Switches", "策略与开关"],
  "historyTab": ["History Cleanup", "整理历史会话"],
  "autoNaming": ["Automatic naming settings", "自动命名设置"],
  "namingMode": ["Naming mode", "工作方式"],
  "currentAssistant": ["Use the current assistant", "当前对话助手起名"],
  "zeroConfigBadge": ["No setup · Recommended", "免配置 · 推荐"],
  "zeroConfigHint": ["Names the current conversation without a separate model or key.", "使用当前对话的助手，无需另配模型或密钥"],
  "backgroundMode": ["Use a separate model", "独立模型起名"],
  "backgroundHint": ["Names conversations in the background after a reply, without using an extra turn.", "回复结束后在后台生成标题，不占用对话轮次"],
  "automation": ["Automation and format", "自动化规则与格式"],
  "nameNew": ["Name new conversations", "新会话自动命名"],
  "nameNewHint": ["Generate a title after the first user message.", "第一轮提问后生成标题"],
  "retitleOnTopic": ["Rename when the topic changes", "主题明显变化时自动改名"],
  "retitleOnTopicHint": ["Keep the existing title for follow-ups on the same topic.", "同一主题的追问保留原标题"],
  "retitleOld": ["Update titles when resuming older conversations", "续聊时更新旧会话标题"],
  "retitleOldHint": ["Add or update titles as you resume older conversations. Manual cleanup is separate.", "继续旧会话时补全或更新标题，不影响手动整理"],
  "protectEdits": ["Protect manually edited titles", "保护手动编辑的标题"],
  "protectEditsHint": ["Lock the title when a manual edit is detected.", "检测到手动改名后自动锁定标题"],
  "tagLanguage": ["Type label language", "类型标签语言"],
  "followPrompt": ["Match the user's message", "跟随提问"],
  "titleZh": ["Chinese", "中文"],
  "titleEn": ["English", "English"],
  "byteLimit": ["Title byte limit", "标题字节上限"],
  "formatPreview": ["Format preview", "格式预览"],
  "backgroundSettings": ["Background model and reasoning", "独立模型与推理档位"],
  "providerUnset": ["Not configured", "暂未配置"],
  "modelConnection": ["Model connection", "模型连接"],
  "providerKind": ["Provider type", "提供方式"],
  "providerNone": ["None (current assistant or local rules only)", "暂不配置（仅使用零配置或规则）"],
  "localCli": ["Local CLI tools (auto-detected, no key required)", "轨道一 · 本机 CLI 工具（自动检测 · 免配 Key）"],
  "generalApi": ["Model APIs (cloud or local)", "轨道二 · 通用 API 接入（支持云端与本地服务）"],
  "agy-cli": ["Antigravity CLI", "Antigravity CLI"],
  "codex-cli": ["Codex CLI", "Codex CLI"],
  "dsh-cli": ["DSH CLI", "DSH CLI"],
  "openai-compatible": ["OpenAI-compatible API", "OpenAI 格式 API"],
  "anthropic-messages": ["Anthropic Messages API", "Anthropic 格式 API"],
  "google-gemini": ["Gemini API", "Gemini 格式 API"],
  "chooseModel": ["Model", "模型选择"],
  "reasoningEffort": ["Reasoning effort", "档位 / 推理强度"],
  "customModel": ["Custom model ID", "自定义模型 ID"],
  "enterModelId": ["Enter a model ID", "输入模型 ID"],
  "vendorPreset": ["Provider preset", "服务商预设"],
  "baseUrl": ["API base URL", "API 基础 URL"],
  "baseUrlExample": ["https://provider.example/v1", "https://provider.example/v1"],
  "apiKey": ["API key", "API Key"],
  "showKey": ["Show key", "显示密钥"],
  "show": ["Show", "显示"],
  "providerAdvanced": ["Advanced (environment variable)", "高级选项（环境变量）"],
  "keyEnv": ["API key environment variable", "API Key 环境变量名"],
  "keyEnvExample": ["OPENAI_API_KEY", "OPENAI_API_KEY"],
  "providerHint": ["These settings are used for background naming and model-assisted history cleanup.", "独立模型起名和历史会话的「使用模型生成」共用此设置"],
  "testProvider": ["Test connection", "测试连接"],
  "saveProvider": ["Save model settings", "保存模型设置"],
  "saveEnable": ["Save and switch to a separate model", "保存并改用独立模型起名"],
  "refreshModels": ["Refresh models", "刷新模型"],
  "fetchModels": ["Fetch models", "拉取可用模型"],
  "clearKey": ["Clear saved key", "清除密钥"],
  "historyLoading": ["Loading recent conversations…", "正在读取近期会话"],
  "steps": ["Cleanup steps", "操作步骤"],
  "stepGenerate": ["Choose a scope and generate suggestions", "选择范围并生成"],
  "stepReview": ["Review and edit", "审阅和微调"],
  "stepApply": ["Apply selected titles", "应用选中的标题"],
  "enableForHistory": ["Enable the plugin at the top to organize history.", "请先在顶部启用插件，再整理历史会话"],
  "previewOptions": ["Preview options", "预览选项"],
  "scope": ["Scope", "范围"],
  "unformatted": ["Unformatted only", "仅未规范"],
  "allUnlocked": ["All unlocked", "全部未锁定"],
  "locked": ["Locked", "已锁定"],
  "withModel": ["Use a model", "使用模型生成"],
  "generate": ["Generate suggestions", "生成改名建议"],
  "titleTable": ["Current and proposed titles", "原名与拟改标题"],
  "togglePage": ["Select or deselect all rows on this page", "全选或取消全选"],
  "selectPage": ["Select this page", "全选本页"],
  "titleColumns": ["Current and proposed titles", "原名与拟改新名"],
  "stateColumn": ["Status", "状态"],
  "actionsColumn": ["Actions", "操作"],
  "rowsLoading": ["Loading…", "正在加载…"],
  "applyInitial": ["Apply selected (0)", "应用选中 (0)"],
  "undo": ["Undo last batch", "撤销上次批量"],
  "refreshHistory": ["Refresh list", "刷新列表"],
  apply: ["Apply selected ({count})", "应用选中 ({count})"],
  confirmUndo: ["Confirm undo", "确认撤销上次批量"],
  languageTarget: ["中文", "EN"],
  languageSwitch: ["Switch interface to Simplified Chinese", "切换为英文界面"],
  showKeyValue: ["Hide key", "隐藏密钥"],
  hide: ["Hide", "隐藏"],
  chooseKind: ["Select a provider type first", "请先选择提供方式"],
  customModelOption: ["Custom model ID…", "自定义模型 ID…"],
  currentProvider: ["Current: {provider} · {model}{effort}", "当前：{provider} · {model}{effort}"],
  defaultModel: ["Default model", "默认模型"],
  cliInstalled: ["{name} (installed, no key required)", "{name}（已安装 · 免配 Key）"],
  cliMissing: ["{name} (not detected)", "{name}（未检测到）"],
  keyAvailable: ["A saved key or environment variable is available. Leave blank to keep it.", "已保存密钥或检测到环境变量（留空保留）"],
  keyNeeded: ["Cloud APIs require a key. You can use an environment variable. For local Ollama or LM Studio, leave the key blank.", "云端接口需要密钥，也可通过环境变量提供。本机 Ollama / LM Studio 可留空。"],
  "vendor.deepseek": ["DeepSeek", "DeepSeek 官方"],
  "vendor.openai": ["OpenAI", "OpenAI 官方"],
  "vendor.kimi": ["Kimi (Moonshot AI)", "Kimi（月之暗面）"],
  "vendor.zhipu": ["Zhipu GLM", "智谱 GLM"],
  "vendor.qwen": ["Alibaba Cloud Model Studio", "通义百炼"],
  "vendor.siliconflow": ["SiliconFlow", "硅基流动"],
  "vendor.volcengine": ["Volcano Ark", "火山方舟"],
  "vendor.openrouter": ["OpenRouter", "OpenRouter"],
  "vendor.gemini": ["Google Gemini (OpenAI-compatible)", "Google Gemini（OpenAI 兼容）"],
  "vendor.ollama": ["Local Ollama (no key required)", "Ollama 本地（无需密钥）"],
  "vendor.lm-studio": ["Local LM Studio (no key required)", "LM Studio 本地（无需密钥）"],
  "vendor.custom": ["Custom OpenAI-compatible endpoint", "自定义 OpenAI 兼容接口"],
  "vendor.anthropic": ["Anthropic", "Anthropic 官方"],
  "vendor.kimi-anthropic": ["Kimi (Anthropic Messages)", "Kimi（Anthropic 协议）"],
  "vendor.zhipu-anthropic": ["Zhipu GLM (Anthropic Messages)", "智谱 GLM（Anthropic 协议）"],
  "vendor.minimax-anthropic": ["MiniMax (Anthropic Messages)", "MiniMax（Anthropic 协议）"],
  "vendor.custom-anthropic": ["Custom Anthropic-compatible endpoint", "自定义 Anthropic 兼容接口"],
  "vendor.google-ai-studio": ["Google AI Studio (Gemini API)", "Google AI Studio（Gemini 原生）"],
  "vendor.google-vertex": ["Google Vertex AI (Express Key)", "Google Vertex（Express Key）"],
  "vendor.custom-gemini": ["Custom Gemini-compatible endpoint", "自定义 Gemini 兼容接口"],
  "model.agy-cli": ["Use Antigravity's default (recommended)", "跟随 Antigravity 默认模型（推荐）"],
  "model.codex-cli": ["Use your local Codex default (recommended)", "跟随本地 Codex 默认配置（推荐）"],
  "model.dsh-cli": ["Use your local DSH default", "跟随本地 DSH 默认配置"],
  effortDefault: ["Default", "默认"],
  effortApiDefault: ["Let the provider decide (recommended)", "不指定 · 跟随默认（推荐）"],
  effortCliLow: ["Low · Recommended for speed", "低 · 极速推荐"],
  effortDshOff: ["Off · Recommended for speed", "关闭推理 · 极速推荐"],
  effortApiOff: ["Off · Fastest and lowest cost", "关闭推理（极速省钱）"],
  "effort.low": ["Low", "低"],
  "effort.medium": ["Medium", "中"],
  "effort.high": ["High", "高"],
  "effort.xhigh": ["Extra high", "超高"],
  "effort.max": ["Maximum", "最高"],
  connected: ["Connected", "已连接"],
  previewOnly: ["Preview only", "仅预览"],
  startupFailed: ["Panel connection failed", "面板连接失败"],
  hostUnavailable: ["Could not connect to the MCP host. Reopen the panel to try again.", "无法连接 MCP 宿主，请重新打开面板。"],
  LS_ENV_MISSING: ["The panel does not have write credentials yet.", "面板尚未取得写入凭据。"],
  LS_BRIDGE_EXPIRED: ["The cached write connection has expired.", "桌面端写入桥接已过期。"],
  LS_AUTH_FAILED: ["Antigravity rejected the write credentials.", "Antigravity 拒绝了当前的写入凭据。"],
  LS_UNREACHABLE: ["Could not reach the Antigravity language server.", "无法连接 Antigravity 语言服务。"],
  LS_ADDRESS_INVALID: ["The Antigravity language server address is invalid.", "Antigravity 语言服务地址无效。"],
  LS_HTTP_ERROR: ["The Antigravity language server returned an error.", "Antigravity 语言服务返回错误。"],
  LS_RESPONSE_INVALID: ["The Antigravity language server returned an unexpected response.", "Antigravity 语言服务返回了无法识别的响应。"],
  LS_WRITE_UNVERIFIED: ["The title change could not be verified. Refresh the list to check the title.", "无法确认标题是否写入。请刷新列表核对标题。"],
  writeUnavailable: ["Writing titles to Antigravity is temporarily unavailable.", "Antigravity 写入通道暂不可用。"],
  repairUnreachable: ["Make sure Antigravity is running and the current conversation is open.", "请先确认 Antigravity 正在运行并打开当前会话。"],
  repairAddress: ["Check the language server address or reopen your Antigravity conversation.", "请检查语言服务地址，或重新打开 Antigravity 会话。"],
  repairAuth: ["Refresh write credentials from an active conversation.", "请在当前活动会话重新获取凭据。"],
  repairInPanel: ["Send a message to reconnect automatically, or click “Connect to edit titles”.", "发送一条消息可触发自动续桥，也可以点击“一键连接写入”。"],
  repairInConversation: ["Send a message in an active conversation to reconnect automatically, or run node bin/agy-title-cli.mjs --cache-ls there, then click Recheck.", "发送一条消息可触发自动续桥，也可以在当前会话运行 node bin/agy-title-cli.mjs --cache-ls，随后重新检测。"],
  sentenceGap: [" ", ""],
  missing: ["The local conversation index is missing. Open a local conversation in Antigravity to create it, then recheck.", "找不到本地会话索引。请在 Antigravity 打开一个本地会话生成索引，再重新检测。"],
  permission_denied: ["This account does not have permission to read the local conversation index. Open the panel as the user running Antigravity, or restore read access and recheck.", "当前账号没有权限读取本地会话索引。请用运行 Antigravity 的账号打开面板，或恢复索引的读取权限后重新检测。"],
  incompatible: ["The local conversation index has an incompatible format or is damaged. Reconnect to read conversations directly from Antigravity.", "本地会话索引的格式不兼容或文件已损坏。请先恢复写入连接，从 Antigravity 读取在线会话。"],
  unreadable: ["Could not read the local conversation index. Verify that Antigravity can open conversations, then recheck. You can also reconnect to read conversations directly from Antigravity.", "无法读取本地会话索引。请确认 Antigravity 能打开会话，随后重新检测。也可以先恢复写入连接读取在线会话。"],
  autoReconnected: ["The write connection was restored automatically.", "写入通道已自动恢复"],
  recheckConnected: ["The write connection is ready.", "写入通道已连接。"],
  recheckDisconnected: ["Still disconnected. The panel will keep checking automatically.", "尚未连接，面板会继续自动检测。"],
  authorizePrompt: ["In the active Antigravity conversation, use run_command to run the Session Title helper once: {command}. This restores the write connection. The panel will recheck automatically. If the command fails, explain why.", "请在当前 Antigravity 会话中使用 run_command 执行一次 Session Title 插件的 {command}，恢复写入桥接。面板会自动检测连接状态，如果命令失败请说明原因。"],
  authorizeFailed: ["The host did not accept the connection request. Ask the assistant in the conversation to restore the write connection.", "宿主未接受连接请求，请在对话中让助手连接写入通道。"],
  authorizeRequested: ["Connection requested. The panel will refresh once connected.", "已自动请求建立连接，完成后将自动刷新。"],
  pendingCount: ["{count} to review", "{count} 待整理"],
  recentCount: ["Recent conversations: {count}", "近期会话 {count} 条"],
  recentSnapshotCount: ["Recent conversations: {count} · Local snapshot", "近期会话 {count} 条 · 本地快照"],
  snapshotUnavailable: ["Local snapshot unavailable", "本地快照不可用"],
  lastBatch: ["Last batch: {count} · {date}", "上批 {count} 条 · {date}"],
  noBatch: ["No batch to undo", "暂无可撤销批次"],
  historyEmpty: ["No conversations in this view.", "当前范围内没有会话。"],
  untitled: ["Untitled conversation", "未命名会话"],
  titlePlaceholder: ["Enter a complete structured title", "输入完整的规范标题"],
  generateToEdit: ["Generate suggestions to edit", "生成建议后可编辑"],
  proposedFor: ["Proposed title for {title}", "拟改新名，{title}"],
  formatted: ["Formatted", "已规范"],
  needsFormatting: ["Unformatted", "未规范"],
  modelFallback: ["Model failed · Used local rules", "模型失败 · 已使用本地规则"],
  modelSuggestion: ["Model suggestion", "模型建议"],
  ruleSuggestion: ["Local rule suggestion", "规则建议"],
  unlock: ["Unlock", "解锁"],
  lock: ["Lock", "锁定"],
  unlockedNotice: ["Title unlocked. You can generate new suggestions.", "已解锁，可重新生成建议。"],
  lockedNotice: ["Title locked. Batch renaming will skip this conversation.", "已锁定，批量改名会跳过这条会话。"],
  restore: ["Restore previous title", "恢复上个标题"],
  restoreTo: ["Restore to: {title}", "恢复为：{title}"],
  restoredTitle: ["Restored title: {title}", "已恢复标题：{title}"],
  rowAction: ["{action}: {title}", "{action}，{title}"],
  selectConversation: ["Select {title}", "选择，{title}"],
  unchanged: ["Title unchanged", "标题未变化"],
  updated: ["Applied", "已应用"],
  restored: ["Restored", "已恢复"],
  batchResult: ["{action} {count} of {total} titles.", "{action} {count} / {total} 条。"],
  undoPrompt: ["Click again to confirm. Later edits and locks will be preserved.", "再次点击确认撤销。随后手工改名或锁定的会话会保留。"],
  batchRefreshFailed: ["The operation finished, but the list could not be refreshed. {reason}", "已执行操作，但刷新列表失败：{reason}"],
  modelPreselected: ["Switched to background naming and selected a recommended model. Review and save the model settings.", "已切换到后台模式并预选推荐模型，请核对后保存模型设置"],
  settingsSaved: ["Settings saved.", "设置已保存。"],
  modelsRefreshed: ["Local models refreshed. If auto-detection fails, recommended presets are shown.", "本机模型列表已刷新；探测失败时显示推荐预设。"],
  fetchingModels: ["Fetching models…", "正在拉取模型…"],
  fetchFailed: ["Could not fetch models. Check your settings and try again.", "拉取模型失败，请检查设置后重试。"],
  fetchedModels: ["Models found: {count}", "已拉取 {count} 个可用模型"],
  keyCleared: ["Saved key cleared. Keys from environment variables remain available.", "已清除保存的密钥；环境变量中的密钥不受影响。"],
  testingModel: ["Testing the model…", "正在测试模型…"],
  chooseProvider: ["Select a model provider first.", "请先选择模型提供方式。"],
  modelTestSample: ["Fix the login cache timeout", "修复登录缓存超时"],
  testSuccessful: ["Test passed · {duration} ms · {title}", "测试成功 · {duration} ms · {title}"],
  testFailed: ["Model test failed.", "模型测试失败。"],
  testFailureReason: ["Test failed · {duration} ms · {reason}", "测试失败 · {duration} ms · {reason}"],
  providerEnabled: ["Model saved and background naming enabled.", "已保存模型，并切换为独立模型起名。"],
  providerSaved: ["Model settings saved.", "模型设置已保存。"],
  generating: ["Generating suggestions with the model…", "正在用模型生成建议…"],
  generationProgress: ["Generating suggestions with the model ({done} / {total})…", "正在用模型生成建议（{done} / {total}）…"],
  generationSummary: ["Suggestions: {count}. Automatically selected: {selected}.", "已生成 {count} 条建议，自动勾选 {selected} 条待应用。"],
  generationFailures: ["Model failures: {count}.", "模型失败 {count} 条。"],
  generationLocal: ["Generated using local rules. Select “Use a model” for suggestions based on the meaning of the conversation.", "当前使用本地规则快速提取；勾选“使用模型生成”可获得完整语义标题。"],
  operationFailed: ["The operation failed. Try again.", "操作失败，请重试。"],
  INTERNAL_ERROR: ["An unexpected error occurred. Check the plugin data directory and try again.", "插件发生异常。请检查插件数据目录后重试。"],
  INVALID_TITLE: ["Enter a complete structured title within the configured byte limit.", "请输入完整的规范标题，并确保未超过字节上限。"],
  INVALID_SETTINGS: ["Some settings are invalid. Use HTTPS or loopback HTTP for an API URL, with no credentials, query, or fragment.", "部分设置无效。API 地址须为 HTTPS 或回环 HTTP，且不能包含凭据、查询参数或片段。"],
  INVALID_API_KEY: ["Enter an API key on a single line.", "请输入单行 API 密钥。"],
  LOCKED: ["This conversation is locked. Unlock it before changing the title.", "这条会话已锁定。请先解锁，再更改标题。"],
  TITLE_CHANGED: ["A title changed or was locked. Refresh the list to review it.", "标题已变化或已锁定，请刷新列表后查看。"],
  NO_PREVIOUS_TITLE: ["This conversation has no previous title to restore.", "这条会话没有可恢复的标题。"],
  CONVERSATION_ID_REQUIRED: ["The conversation ID is missing. Refresh the list and try again.", "缺少会话 ID，请刷新列表后重试。"],
  PRIVATE_FILE_PERMISSIONS: ["The credential file must be a regular file with permissions set to 0600.", "凭据须保存在权限为 0600 的普通文件中。"],
  DATA_READ_FAILED: ["Could not read plugin data. Check file permissions and JSON syntax.", "无法读取插件数据。请检查文件权限和 JSON 格式。"],
  STORE_BUSY: ["Another title operation is in progress. Refresh and try again.", "另一个标题操作正在写入，请刷新后重试。"],
  DISABLED: ["Enable the plugin before organizing history.", "请先启用插件，再整理历史会话。"],
  INVALID_PAGINATION: ["The page request was invalid. Refresh the list and try again.", "分页请求无效，请刷新列表后重试。"],
  DUPLICATE_CONVERSATION: ["A conversation appears more than once in this batch.", "该批次包含重复的会话。"],
  CHILD_CONVERSATION: ["Child conversations cannot be renamed in history cleanup.", "历史整理不支持批量更改子会话标题。"],
  UNCHANGED: ["Title unchanged", "标题未变化"],
  TRANSCRIPT_UNAVAILABLE: ["The conversation transcript is unavailable.", "无法读取会话内容。"],
  PROVIDER_UNCONFIGURED: ["Check the provider, model, and reasoning settings.", "请检查模型提供方式、模型 ID 和推理档位。"],
  PROVIDER_FAILED: ["Could not reach or run the model provider.", "无法连接或运行模型服务。"],
  PROVIDER_OUTPUT_INVALID: ["The model did not return a usable title.", "模型未返回可用的标题。"],
  VERTEX_LIST_UNSUPPORTED: ["Vertex AI does not list models here. Enter a model ID and use “Test connection” to check it.", "Vertex 模式不支持在线列出模型，请直接填模型 ID 并点「测试连接」验证。"],
  providerBaseUrlRequired: ["Select an API type and enter its base URL.", "请选择 API 格式并填写基础 URL。"],
  providerKeyRequired: ["Enter an API key. For local Ollama or LM Studio, leave it blank.", "请填写 API 密钥。本机 Ollama / LM Studio 可留空。"],
  providerModelRequired: ["Enter a model ID.", "请填写模型 ID。"],
  providerEffortUnsupported: ["This provider does not support the selected reasoning effort.", "该服务不支持所选推理档位。"],
  providerNativeCliRequired: ["Install the native executable or the npm launcher for this CLI.", "请安装该 CLI 的原生可执行文件或 npm 启动器。"],
  providerDshDefaultRequired: ["When setting only the reasoning effort, configure a default provider and model in DSH first.", "只指定推理档位时，请先在 DSH 中配置默认服务和模型。"],
  providerUnsafeOutput: ["The model returned unsafe content.", "模型返回了不安全的内容。"],
  providerTimeout: ["The model service did not respond in time.", "请求超时：模型服务未在限时内响应。"],
  providerUnreachable: ["Could not reach the model service. Check the address or start the local server.", "无法连接模型服务。请检查地址或确认本地服务已启动。"],
  providerResponseInvalid: ["Could not read the response. Check the API type and base URL.", "无法读取模型服务响应，请检查接口格式与基础 URL。"],
  providerHttpAuth: ["The API key is invalid or lacks permissions (HTTP {status}).", "API 密钥无效或无权访问（HTTP {status}）。"],
  providerHttpMissing: ["Endpoint or model not found (HTTP {status}). Check the base URL and model ID.", "接口地址或模型不存在（HTTP {status}），请检查基础 URL 与模型 ID。"],
  providerHttpLimit: ["The service is busy or the quota has been exhausted (HTTP {status}).", "服务繁忙或额度用完（HTTP {status}）。"],
  providerHttpOther: ["The model service returned HTTP {status}.", "模型服务返回异常（HTTP {status}）。"],
} satisfies Record<string, [string, string]>;

export type Language = 'en' | 'zh';
type MessageKey = keyof typeof messages;
type Params = Record<string, string | number>;
export type Copy = () => string;
export type Diagnostic = { code?: string; diagnostic?: string; httpStatus?: number };

export class ToolError extends Error {
  constructor(readonly details: Diagnostic) { super(details.code); }
}

const languageKey = 'agy-session-title.ui-lang';

export function detectLanguage(browser: Pick<Navigator, 'languages' | 'language'>) {
  try {
    const saved = localStorage.getItem(languageKey);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch { /* Sandboxed hosts may deny access to storage. */ }
  const preferred = browser.languages?.[0] || browser.language;
  return preferred?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function persistLanguage(language: Language) {
  try { localStorage.setItem(languageKey, language); } catch { /* Keep the in-memory choice. */ }
}

export function createTranslator(initial: Language) {
  let language = initial;
  const bindings = new WeakMap<Element, Map<string, Copy>>();
  const locale = (): Language => language;
  const setLanguage = (next: Language) => { language = next; };
  const hasMessage = (key: string): key is MessageKey => Object.hasOwn(messages, key);
  const t = (key: MessageKey, params: Params = {}) => messages[key][language === 'zh' ? 1 : 0]
    .replace(/\{(\w+)\}/g, (placeholder, name) => String(params[name] ?? placeholder));
  const msg = (key: MessageKey, params?: Params): Copy => () => t(key, params);

  function render(element: Element, attribute: string, value: string) {
    if (attribute === 'text') {
      if (element.textContent !== value) element.textContent = value;
    } else if (element.getAttribute(attribute) !== value) element.setAttribute(attribute, value);
  }

  function setCopy(element: Element, copy: Copy, attribute = 'text') {
    let entry = bindings.get(element);
    if (!entry) bindings.set(element, entry = new Map());
    entry.set(attribute, copy);
    render(element, attribute, copy());
  }

  const attributes = {
    'data-i18n': 'text',
    'data-i18n-aria': 'aria-label',
    'data-i18n-placeholder': 'placeholder',
    'data-i18n-title': 'title',
    'data-i18n-label': 'label',
  };

  function translate(root: Document) {
    root.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
    // Static labels contain only text; inputs, tabs and row controls stay mounted.
    for (const element of root.querySelectorAll('*')) {
      const entry = bindings.get(element);
      for (const [marker, attribute] of Object.entries(attributes)) {
        if (entry?.has(attribute)) continue;
        const key = element.getAttribute(marker);
        if (key && hasMessage(key)) render(element, attribute, t(key));
      }
      for (const [attribute, copy] of entry ?? []) render(element, attribute, copy());
    }
  }

  function errorText(error?: Diagnostic, fallback: MessageKey = 'operationFailed') {
    const status = error?.httpStatus;
    if (typeof status === 'number' && error?.code === 'PROVIDER_HTTP_ERROR') {
      const key = status === 401 || status === 403 ? 'providerHttpAuth'
        : status === 404 ? 'providerHttpMissing' : status === 429 ? 'providerHttpLimit' : 'providerHttpOther';
      return t(key, { status });
    }
    const key = error?.diagnostic ?? (error?.code === 'LS_AUTH_REJECTED' ? 'LS_AUTH_FAILED' : error?.code);
    return key && hasMessage(key) ? t(key) : t(fallback);
  }

  return { locale, setLanguage, t, msg, setCopy, translate, errorText, hasMessage };
}
