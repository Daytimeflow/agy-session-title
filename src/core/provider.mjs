import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir, homedir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { accessSync, closeSync, constants, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { delimiter, extname, join, posix, win32 } from 'node:path';
import { pathEntries, withPath } from '../../bin/node-runtime.mjs';
import { API_PROVIDER_KINDS, endpointScope, isApiProviderKind, isLoopbackHost, parseSettingsPatch, PluginError } from './store.mjs';
import { assembleSessionTitle, buildDynamicRetitlePrompt, buildFirstPrompt, classifyHeuristic, parseTypeAndTheme } from './title-engine.mjs';

const run = promisify(execFile);

const model = (id, label = id) => ({ id, label });
const vendor = (kind, id, label, baseUrl = '', apiKeyEnv = '', models = [], keyless = false) => ({
  kind, id, label, baseUrl, apiKeyEnv, models: models.map(id => model(id)), ...(keyless && { keyless }),
});
const [openai, anthropic, gemini] = API_PROVIDER_KINDS;
export const PROVIDER_PRESETS = {
  agyModels: [model('', '跟随 Antigravity 默认模型（推荐）'), ...['flash_lite', 'flash', 'pro'].map(id => model(id))],
  codexModels: [model('', '跟随本地 Codex 默认配置（推荐）'), ...['gpt-5.4-mini', 'gpt-5.4', 'o4-mini'].map(id => model(id))],
  dshModels: [model('', '跟随本地 DSH 默认配置'), ...['deepseek-chat', 'deepseek-reasoner'].map(id => model(id))],
  cliEfforts: [model('', '默认'), model('low', '低 · 极速推荐'), model('medium', '中'), model('high', '高'), model('xhigh', '超高')],
  dshEfforts: [model('', '默认'), model('off', '关闭推理 · 极速推荐'), model('low', '低'), model('high', '高'), model('max', '最高')],
  apiEfforts: [model('', '不指定 · 跟随默认（推荐）'), model('off', '关闭推理（极速省钱）'), model('low', '低'), model('medium', '中'), model('high', '高')],
  vendors: [
    vendor(openai, 'deepseek', 'DeepSeek 官方', 'https://api.deepseek.com/v1', 'DEEPSEEK_API_KEY', ['deepseek-chat', 'deepseek-reasoner']),
    vendor(openai, 'openai', 'OpenAI 官方', 'https://api.openai.com/v1', 'OPENAI_API_KEY', ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano']),
    vendor(openai, 'kimi', 'Kimi（月之暗面）', 'https://api.moonshot.cn/v1', 'MOONSHOT_API_KEY', ['kimi-k2-0711-preview', 'moonshot-v1-8k']),
    vendor(openai, 'zhipu', '智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4', 'ZHIPU_API_KEY', ['glm-4-flash', 'glm-4-air']),
    vendor(openai, 'qwen', '通义百炼', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'DASHSCOPE_API_KEY', ['qwen-turbo', 'qwen-plus']),
    vendor(openai, 'siliconflow', '硅基流动', 'https://api.siliconflow.cn/v1', 'SILICONFLOW_API_KEY', ['Qwen/Qwen2.5-7B-Instruct', 'deepseek-ai/DeepSeek-V3']),
    vendor(openai, 'volcengine', '火山方舟', 'https://ark.cn-beijing.volces.com/api/v3', 'ARK_API_KEY'),
    vendor(openai, 'openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY', ['google/gemini-2.5-flash', 'deepseek/deepseek-chat-v3-0324', 'openai/gpt-4o-mini']),
    vendor(openai, 'gemini', 'Google Gemini（OpenAI 兼容）', 'https://generativelanguage.googleapis.com/v1beta/openai', 'GEMINI_API_KEY', ['gemini-2.5-flash']),
    vendor(openai, 'ollama', 'Ollama 本地（无需密钥）', 'http://127.0.0.1:11434/v1', '', ['qwen2.5:7b', 'llama3.2'], true),
    vendor(openai, 'lm-studio', 'LM Studio 本地（无需密钥）', 'http://127.0.0.1:1234/v1', '', [], true),
    vendor(openai, 'custom', '自定义 OpenAI 兼容接口'),
    vendor(anthropic, 'anthropic', 'Anthropic 官方', 'https://api.anthropic.com', 'ANTHROPIC_API_KEY', ['claude-haiku-4-5', 'claude-sonnet-4-5']),
    vendor(anthropic, 'kimi-anthropic', 'Kimi（Anthropic 协议）', 'https://api.moonshot.cn/anthropic', 'MOONSHOT_API_KEY', ['kimi-k2-0711-preview']),
    vendor(anthropic, 'zhipu-anthropic', '智谱 GLM（Anthropic 协议）', 'https://open.bigmodel.cn/api/anthropic', 'ZHIPU_API_KEY', ['glm-4.5-air']),
    vendor(anthropic, 'minimax-anthropic', 'MiniMax（Anthropic 协议）', 'https://api.minimaxi.com/anthropic', 'MINIMAX_API_KEY', ['MiniMax-M1']),
    vendor(anthropic, 'custom-anthropic', '自定义 Anthropic 兼容接口'),
    vendor(gemini, 'google-ai-studio', 'Google AI Studio（Gemini 原生）', 'https://generativelanguage.googleapis.com/v1beta', 'GEMINI_API_KEY', ['gemini-2.5-flash', 'gemini-2.5-flash-lite']),
    vendor(gemini, 'google-vertex', 'Google Vertex（Express Key）', 'https://aiplatform.googleapis.com/v1', 'GOOGLE_CLOUD_API_KEY', ['gemini-2.5-flash']),
    vendor(gemini, 'custom-gemini', '自定义 Gemini 兼容接口'),
  ],
};

function readCodexModel(env) {
  let fd;
  try {
    const path = join(env.HOME || homedir(), '.codex', 'config.toml');
    const maxBytes = 256 * 1024;
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return;
    const buffer = Buffer.alloc(maxBytes + 1);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    if (bytes > maxBytes) return;
    for (const line of buffer.toString('utf8', 0, bytes).split(/\r?\n/)) {
      if (/^\s*#/.test(line)) continue;
      const match = line.match(/^\s*model\s*=\s*"([A-Za-z0-9][A-Za-z0-9._:/-]{0,199})"\s*(?:#.*)?$/);
      if (match) return match[1];
      // Only read a simple top-level scalar. Leave complex TOML to Codex itself.
      if (/^\s*\[/.test(line) || /"""|'''/.test(line)) break;
    }
  } catch { /* The default choice delegates to Codex if config is unavailable. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

function withConfiguredModels([defaultModel, ...presets], configured) {
  const byId = new Map(configured.map(item => [item.id, item]));
  for (const preset of presets) if (!byId.has(preset.id)) byId.set(preset.id, preset);
  return [defaultModel, ...byId.values()];
}
// Read only simple scalar identifiers from the relevant YAML paths. Never evaluate YAML tags.
export function readDshCatalog(env = process.env) {
  const home = env.DSH_HOME || join(env.HOME || homedir(), '.dsh');
  let defaultProvider, defaultModel;
  const configured = [];
  const identifier = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
  const scalar = value => {
    const match = value.match(/^\s*["']?([A-Za-z0-9][A-Za-z0-9._:/-]*)["']?\s*(?:#.*)?$/);
    return match?.[1];
  };
  for (const path of [join(home, 'profiles/headless/cordis.patch.yml'), join(home, 'cordis.patch.yml')]) {
    let text;
    try { text = readFileSync(path, 'utf8'); } catch { continue; }
    let inDefault = false, localProvider, localModel, providersIndent = -1, providerIndent = -1, modelsIndent = -1, modelEntryIndent = -1, providerName;
    const flushDefault = () => {
      if (!defaultProvider && localProvider && localModel) { defaultProvider = localProvider; defaultModel = localModel; }
      localProvider = localModel = undefined;
    };
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^( *)(.*)$/); const indent = match[1].length; const part = match[2];
      if (!part || part.startsWith('#')) continue;
      if (/^-\s+id:\s*/.test(part) && indent === 0) {
        if (inDefault) flushDefault();
        inDefault = /^-\s+id:\s*["']?agent-default-model["']?\s*(?:#.*)?$/.test(part);
        providersIndent = providerIndent = modelsIndent = -1;
      }
      if (inDefault) {
        const item = part.match(/^(provider|model):\s*(.*)$/);
        if (item) { const value = scalar(item[2]); if (item[1] === 'provider') localProvider = value; else localModel = value; }
      }
      if (/^providers:\s*(?:#.*)?$/.test(part)) { providersIndent = indent; providerIndent = modelsIndent = -1; continue; }
      if (providersIndent < 0) continue;
      if (indent <= providersIndent) { providersIndent = providerIndent = modelsIndent = -1; continue; }
      if (modelsIndent >= 0 && (indent > modelsIndent || indent === modelsIndent && part.startsWith('- '))) {
        if (modelEntryIndent < 0) modelEntryIndent = indent;
        if (indent !== modelEntryIndent) continue;
        const item = part.match(/^(?:-\s+)?(?:id:\s*)?["']?([A-Za-z0-9][A-Za-z0-9._:/-]*?)["']?(?:\s*:\s*(?:#.*)?)?\s*$/);
        if (item && identifier.test(item[1]) && !['id', 'name', 'label'].includes(item[1])) configured.push(model(`${providerName}/${item[1]}`));
        continue;
      }
      if (modelsIndent >= 0 && indent <= modelsIndent) modelsIndent = -1;
      if (providerIndent >= 0 && indent <= providerIndent) { providerIndent = -1; providerName = undefined; }
      if (providerIndent < 0) {
        const item = part.match(/^["']?([A-Za-z0-9][A-Za-z0-9._:-]*)["']?:\s*(?:#.*)?$/);
        if (item) { providerName = item[1]; providerIndent = indent; }
      } else if (/^models:\s*(?:#.*)?$/.test(part)) { modelsIndent = indent; modelEntryIndent = -1; }
    }
    if (inDefault) flushDefault();
  }
  const defaults = defaultProvider && defaultModel ? [model(`${defaultProvider}/${defaultModel}`)] : [];
  return { defaultProvider, defaultModel, models: [...new Map([...defaults, ...configured].map(item => [item.id, item])).values()] };
}

export function resolveAgyCliModel(value = '', effort = '') {
  const families = ['gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-neon', 'claude-sonnet-5-5', 'claude-opus-5-5'];
  const family = families.find(name => value === name || value.startsWith(`${name}-`) && /^(low|medium|high|xhigh)$/.test(value.slice(name.length + 1)));
  if (!family || !effort) return value;
  const resolved = effort === 'xhigh' && !['gemini-4-hydrogen', 'gemini-4-neon'].includes(family) ? 'high' : effort;
  return `${family}-${resolved}`;
}

export function providerSearchDirs(env, platform = process.platform) {
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  const home = windows ? env.USERPROFILE || env.HOME : env.HOME;
  const under = (base, ...parts) => base ? path.join(base, ...parts) : '';
  const locations = windows ? [
    under(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin'),
    under(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'resources', 'app', 'bin'),
    under(env.LOCALAPPDATA, 'Programs', 'Antigravity', 'bin'),
    under(env.LOCALAPPDATA, 'Programs', 'Antigravity'),
    under(env.ProgramFiles, 'Antigravity', 'resources', 'app', 'bin'),
    under(env.APPDATA, 'npm'),
  ] : ['/opt/homebrew/bin', '/usr/local/bin'];
  const value = env.PATH ?? (windows ? Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] : '');
  const localBin = under(home, '.local', 'bin');
  const fallback = windows ? [localBin, ...locations] : [...locations, localBin];
  return [...new Set([...pathEntries(value, platform), ...fallback.filter(dir => path.isAbsolute(dir))])];
}

function isExecutable(candidate) {
  try {
    accessSync(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return statSync(candidate).isFile();
  } catch { return false; }
}

export function findProviderExecutable(name, dirs, env, platform = process.platform, isFile = isExecutable) {
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  const extensions = windows ? [...new Set([
    ...(env.PATHEXT || '').toLowerCase().split(';').filter(ext => ['.exe', '.cmd', '.bat'].includes(ext)),
    '.exe', '.cmd', '.bat',
  ])] : [''];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, name + ext);
      if (isFile(candidate)) return candidate;
    }
  }
}

export function providerInvocation(file, args, env, { allowBatch = true, platform = process.platform } = {}) {
  if (platform !== 'win32' || !/^\.(?:cmd|bat)$/i.test(extname(file))) return [file, args];

  // npm/cmd-shim uses %dp0% and older launchers may use %~dp0.
  // Resolve quoted, local script/executable targets to avoid cmd interpretation.
  const path = win32;
  if (statSync(file).size <= 32 * 1024) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/"(?:%dp0%|%~dp0)[\\/]?([^"%\r\n]+\.(?:[cm]?js|exe))"\s+%\*/gi)) {
      const target = path.resolve(path.dirname(file), match[1]);
      if (!isExecutable(target)) continue;
      return /\.exe$/i.test(target) ? [target, args] : [process.execPath, [target, ...args]];
    }
  }

  // A generic batch file may expand %* again. Accept only arguments that remain
  // literal after both parses. User prompts are never passed to this shell.
  if (!allowBatch || /["%!?^\r\n]/.test(file) || args.some(arg => !/^[\w .:/\\-]+$/.test(arg))) {
    throw providerIssue('PROVIDER_UNCONFIGURED', 'Use a native CLI executable or an npm launcher for this provider.', 'providerNativeCliRequired');
  }
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || process.env.SystemRoot;
  if (!systemRoot || !path.isAbsolute(systemRoot)) throw new PluginError('PROVIDER_UNCONFIGURED', 'Windows SystemRoot is unavailable.');
  const command = [file, ...args].map(arg => '"' + arg + '"').join(' ');
  return [path.join(systemRoot, 'System32', 'cmd.exe'), ['/d', '/s', '/v:off', '/c', '"' + command + '"'], { windowsVerbatimArguments: true }];
}

export async function discoverProviderCatalog({ env = process.env, probeAgyModels = false } = {}) {
  const dirs = providerSearchDirs(env);
  const agy = findProviderExecutable('agy', dirs, env);
  let agyModels = PROVIDER_PRESETS.agyModels;
  if (agy && probeAgyModels) {
    agyModels = await (async () => {
      try {
        const [command, args, options] = providerInvocation(agy, ['models'], env);
        const { stdout } = await run(command, args, { ...options, env: withPath(env, dirs.join(delimiter)),
          timeout: 12000, maxBuffer: 65536, windowsHide: true });
        const parsed = stdout.split(/\r?\n/).flatMap(line => {
          const [id, label, ...rest] = line.split('\t');
          return id && label && !rest.length && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(id.trim())
            ? [model(id.trim(), `${label.trim()} · ${id.trim()}`)] : [];
        });
        return parsed.length ? [...new Map([...PROVIDER_PRESETS.agyModels, ...parsed].map(item => [item.id, item])).values()] : PROVIDER_PRESETS.agyModels;
      } catch { return PROVIDER_PRESETS.agyModels; }
    })();
  }
  const dsh = readDshCatalog(env);
  const codexModel = readCodexModel(env);
  return { providers: {
    'agy-cli': { installed: Boolean(agy), supportsModel: true, models: agyModels, efforts: PROVIDER_PRESETS.cliEfforts },
    'codex-cli': { installed: Boolean(findProviderExecutable('codex', dirs, env)), supportsModel: true,
      models: withConfiguredModels(PROVIDER_PRESETS.codexModels, codexModel ? [model(codexModel)] : []), efforts: PROVIDER_PRESETS.cliEfforts },
    'dsh-cli': { installed: Boolean(findProviderExecutable('dsh', dirs, env)), supportsModel: true,
      models: withConfiguredModels(PROVIDER_PRESETS.dshModels, dsh.models), efforts: PROVIDER_PRESETS.dshEfforts },
    ...Object.fromEntries(API_PROVIDER_KINDS.map(kind => [kind, { supportsModel: true, models: [], efforts: PROVIDER_PRESETS.apiEfforts }])),
  }, vendors: PROVIDER_PRESETS.vendors };
}

const apiTimeoutMs = 24_000;
const anthropicBudgets = { low: 2048, medium: 8192, high: 16384 };
const geminiBudgets = { off: 0, low: 2048, medium: 8192, high: 24576 };
const withVersion = (endpoint, version = /\/v\d+$/) => version.test(endpoint) ? endpoint : `${endpoint}/v1`;
const isVertex = host => host === 'aiplatform.googleapis.com' || host.endsWith('-aiplatform.googleapis.com') || host.endsWith('.aiplatform.googleapis.com');
const isDeepSeek = host => host === 'deepseek.com' || host.endsWith('.deepseek.com');
const list = value => Array.isArray(value) ? value : [];
const textParts = parts => list(parts).map(part => typeof part?.text === 'string' ? part.text : '').join('');

function providerIssue(code, message, diagnostic) {
  return Object.assign(new PluginError(code, message), { diagnostic });
}

function apiConnection(store, provider, apiKey) {
  parseSettingsPatch({ backgroundProvider: provider });
  if (!isApiProviderKind(provider?.kind) || !provider.baseUrl) {
    throw providerIssue('PROVIDER_UNCONFIGURED', '请选择 API 格式并填写 Base URL', 'providerBaseUrlRequired');
  }
  const { origin, endpoint } = endpointScope(provider.baseUrl);
  const host = new URL(origin).hostname;
  const key = apiKey?.trim() || store.getApiKey(provider)?.trim();
  if (!key && !isLoopbackHost(host)) {
    throw providerIssue('PROVIDER_UNCONFIGURED', '还没有填写 API Key（本机 Ollama / LM Studio 可留空）', 'providerKeyRequired');
  }
  const headers = {};
  if (provider.kind === anthropic) {
    headers['anthropic-version'] = '2023-06-01';
    if (key) headers['x-api-key'] = key;
  } else if (key) {
    if (provider.kind === gemini) headers['x-goog-api-key'] = key;
    else headers.Authorization = `Bearer ${key}`;
  }
  return { endpoint, host, key, headers };
}

function formatProviderError(error, api = true) {
  if (error instanceof PluginError) {
    const { code, message, diagnostic, httpStatus } = error;
    return { code, message, ...(diagnostic && { diagnostic }), ...(httpStatus && { httpStatus }) };
  }
  let message = 'Unable to reach or run the model provider.';
  let diagnostic;
  if (api) {
    if (['TimeoutError', 'AbortError'].includes(error?.name)) {
      diagnostic = 'providerTimeout';
      message = '请求超时：服务器未在限时内响应';
    } else if (['ECONNREFUSED', 'ENOTFOUND'].some(code => error?.code === code || error?.cause?.code === code)
      || error?.message === 'fetch failed') {
      diagnostic = 'providerUnreachable';
      message = '连不上服务器：请检查地址是否正确，或本地服务是否已启动';
    } else {
      diagnostic = 'providerResponseInvalid';
      message = '无法读取模型服务响应，请检查接口格式与 Base URL';
    }
  }
  return { code: 'PROVIDER_FAILED', message, ...(diagnostic && { diagnostic }) };
}

async function fetchApiJson(url, options, signal) {
  const timeout = AbortSignal.timeout(apiTimeoutMs);
  const response = await fetch(url, {
    ...options, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    await response.body?.cancel();
    const { status } = response;
    const message = {
      401: 'API Key 不对或无权限（HTTP 401）',
      403: 'API Key 不对或无权限（HTTP 403）',
      404: '接口地址或模型不存在（HTTP 404），请检查 Base URL 与模型 ID',
      429: '服务繁忙或额度用完（HTTP 429）',
    }[status] ?? `服务返回异常（HTTP ${status}）`;
    throw Object.assign(new PluginError('PROVIDER_HTTP_ERROR', message), { httpStatus: status });
  }
  return response.json();
}

async function callApiProvider(store, provider, prompt, signal, apiKey) {
  const { endpoint, host, headers, key } = apiConnection(store, provider, apiKey);
  const { kind, model: id, effort } = provider;
  if (!id) throw providerIssue('PROVIDER_UNCONFIGURED', '请填写模型 ID', 'providerModelRequired');
  const user = { role: 'user', content: prompt.user };
  let url, body;
  if (kind === anthropic) {
    url = `${withVersion(endpoint)}/messages`;
    const budget = Object.hasOwn(anthropicBudgets, effort) ? anthropicBudgets[effort] : 0;
    body = { model: id, system: prompt.system, messages: [user], max_tokens: budget ? budget + 1024 : 512 };
    if (effort === 'off') body.thinking = { type: 'disabled' };
    if (budget) body.thinking = { type: 'enabled', budget_tokens: budget };
  } else if (kind === gemini) {
    const base = isVertex(host) ? `${withVersion(endpoint, /\/v\d+(?:beta\d*|alpha\d*)?$/)}/publishers/google` : endpoint;
    url = `${base}/models/${encodeURIComponent(id)}:generateContent`;
    body = { systemInstruction: { parts: [{ text: prompt.system }] }, contents: [{ role: 'user', parts: [{ text: prompt.user }] }] };
    if (Object.hasOwn(geminiBudgets, effort)) {
      const usesLevel = /^gemini-(?:3(?:\.\d+)?-(?:pro|flash)|[4-9]|[1-9]\d)/i.test(id);
      const thinkingConfig = usesLevel ? { thinkingLevel: effort === 'off' ? 'LOW' : effort.toUpperCase() }
        : { thinkingBudget: geminiBudgets[effort] };
      body.generationConfig = { thinkingConfig };
    }
  } else {
    url = `${endpoint}/chat/completions`;
    body = { model: id, temperature: 0, max_tokens: 512, messages: [{ role: 'system', content: prompt.system }, user] };
    if (Object.hasOwn(anthropicBudgets, effort)) body.reasoning_effort = effort;
    if (effort === 'off' && isDeepSeek(host)) body.thinking = { type: 'disabled' };
  }
  const result = await fetchApiJson(url, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, signal);
  let output;
  if (kind === anthropic) {
    output = textParts(list(result?.content).filter(part => part?.type === 'text'));
  } else if (kind === gemini) {
    output = textParts(list(result?.candidates?.[0]?.content?.parts).filter(part => part?.thought !== true));
  } else {
    const content = result?.choices?.[0]?.message?.content;
    output = typeof content === 'string' ? content : textParts(list(content).filter(part => part?.type === 'text' || part?.type === undefined));
  }
  if (key && output.includes(key)) throw providerIssue('PROVIDER_OUTPUT_INVALID', '模型返回了不安全的内容', 'providerUnsafeOutput');
  return output;
}

export async function fetchProviderModels({ store, provider, apiKey, signal }) {
  const started = Date.now();
  try {
    const { endpoint, host, key, headers } = apiConnection(store, provider, apiKey);
    const { kind } = provider;
    if (kind === gemini && isVertex(host)) {
      throw new PluginError('VERTEX_LIST_UNSUPPORTED', 'Vertex 模式不支持在线列出模型，请直接填模型 ID 并点「测试连接」验证。');
    }
    const url = kind === anthropic ? `${withVersion(endpoint)}/models?limit=1000`
      : `${endpoint}/models${kind === gemini ? '?pageSize=1000' : ''}`;
    const result = await fetchApiJson(url, { method: 'GET', headers }, signal);
    const models = new Map();
    const entries = kind === gemini ? list(result?.models).filter(item => list(item?.supportedGenerationMethods).includes('generateContent'))
      : list(result?.data ?? (kind === openai ? result?.models : undefined));
    for (const item of entries) {
      const name = kind === gemini ? item?.name : item?.id ?? (kind === openai ? item?.name : undefined);
      if (typeof name !== 'string') continue;
      const id = (kind === gemini ? name.replace(/^models\//, '') : name).trim();
      if (!id || id.length > 200 || (key && id.includes(key)) || models.has(id)) continue;
      const label = kind === gemini ? item.displayName : kind === anthropic ? item.display_name : undefined;
      models.set(id, model(id, typeof label === 'string' && label.trim() && !(key && label.includes(key)) ? label.trim().slice(0, 200) : id));
    }
    return { ok: true, models: [...models.values()], durationMs: Date.now() - started };
  } catch (error) {
    return { ok: false, durationMs: Date.now() - started, ...formatProviderError(error) };
  }
}

async function callProvider(store, provider, prompt, signal, apiKey) {
  const efforts = provider.kind === 'dsh-cli' ? PROVIDER_PRESETS.dshEfforts : isApiProviderKind(provider.kind) ? PROVIDER_PRESETS.apiEfforts : PROVIDER_PRESETS.cliEfforts;
  if (provider.effort && !efforts.some(item => item.id === provider.effort)) throw providerIssue('PROVIDER_UNCONFIGURED', 'The selected reasoning effort is not supported by this provider.', 'providerEffortUnsupported');
  if (isApiProviderKind(provider.kind)) return callApiProvider(store, provider, prompt, signal, apiKey);
  const dirs = providerSearchDirs(process.env);
  const env = { ...withPath(process.env, dirs.join(delimiter)), AGY_SESSION_TITLE_HOOK: '1' };
  delete env.ANTIGRAVITY_CSRF_TOKEN;
  delete env.ANTIGRAVITY_LS_ADDRESS;
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  delete env.PLUGIN_ROOT;
  delete env.PLUGIN_DATA;
  const cwd = await mkdtemp(join(tmpdir(), 'agy-title-provider-'));
  try {
    const cliPrompt = `System instructions:\n${prompt.system}\n\nUser input:\n${prompt.user}`;
    let command, args;
    if (provider.kind === 'agy-cli') {
      const resolved = resolveAgyCliModel(provider.model, provider.effort);
      command = 'agy'; args = ['--disable-slash-commands', '--mode', 'plan', '--print-timeout', '20s',
        '--settings', '{"pluginsDisabled":true}', ...(resolved ? ['--model', resolved] : []), '-p', cliPrompt];
    } else if (provider.kind === 'codex-cli') {
      command = 'codex'; args = ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-rules', '--sandbox', 'read-only',
        ...(provider.model ? ['-m', provider.model] : []), ...(provider.effort ? ['-c', `model_reasoning_effort="${provider.effort}"`] : []), '-'];
    } else if (provider.kind === 'dsh-cli') {
      command = 'dsh'; args = ['--profile', 'headless'];
      if (provider.model || provider.effort) {
        const catalog = readDshCatalog(env);
        let targetProvider = catalog.defaultProvider || 'deepseek-official';
        let targetModel = provider.model || catalog.defaultModel;
        if (provider.model?.includes('/')) [targetProvider, targetModel] = [targetModel.slice(0, targetModel.indexOf('/')), targetModel.slice(targetModel.indexOf('/') + 1)];
        if (!targetProvider || !targetModel) throw providerIssue('PROVIDER_UNCONFIGURED', 'DSH requires a configured default provider and model when only an effort is selected.', 'providerDshDefaultRequired');
        const patchPath = join(cwd, 'dsh-patch.json');
        await writeFile(patchPath, JSON.stringify([{ id: 'agent-default-model', config: { provider: targetProvider, model: targetModel,
          ...(provider.effort && { reasoningEffort: provider.effort }) } }]), { mode: 0o600 });
        args.push('--patch', patchPath);
      }
      args.push('--permission-mode', 'read-only', '-');
    } else throw new PluginError('PROVIDER_UNCONFIGURED', 'Choose a model provider.');
    const file = findProviderExecutable(command, dirs, env);
    if (!file) throw new PluginError('PROVIDER_UNCONFIGURED', 'The selected CLI was not found. Install it or add it to PATH.');
    const [executable, argv, options] = providerInvocation(file, args, env, { allowBatch: command !== 'agy' });
    const childRun = run(executable, argv, { ...options, cwd, env, signal, maxBuffer: 65536, windowsHide: true });
    if (command === 'codex' || command === 'dsh') {
      // A CLI that exits early can close the input pipe before consuming the prompt.
      // The execFile result still reports the exit, timeout, and launch errors.
      childRun.child.stdin.on('error', () => {});
      childRun.child.stdin.end(cliPrompt);
    }
    const { stdout } = await childRun;
    return stdout.trim();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function testProvider({ store, settings, provider, apiKey, sampleMessage = '修复登录缓存超时' }) {
  const started = Date.now();
  try {
    const raw = await callProvider(store, provider, buildFirstPrompt(sampleMessage), AbortSignal.timeout(24_000), apiKey);
    const parsed = typeof raw === 'string' && !raw.trim().includes('\n') && parseTypeAndTheme(raw.trim());
    const title = parsed && assembleSessionTitle(parsed.type, parsed.theme, settings.locale, sampleMessage, settings.maxBytes);
    if (!title) throw new PluginError('PROVIDER_OUTPUT_INVALID', 'The model did not return a valid type and theme.');
    return { ok: true, title, source: 'llm', durationMs: Date.now() - started };
  } catch (error) {
    return { ok: false, durationMs: Date.now() - started,
      ...formatProviderError(error, isApiProviderKind(provider?.kind)) };
  }
}

export function heuristicSuggestion(settings, message) {
  if (!message) return { source: 'heuristic' };
  const { type, theme, source } = classifyHeuristic(message);
  return { title: assembleSessionTitle(type, theme, settings.locale, message, settings.maxBytes), source };
}

export async function suggestTitle({ store, settings, messages, currentTitle, useModel, signal }) {
  if (!messages.length) return { source: 'heuristic', ...(useModel && { providerError: 'TRANSCRIPT_UNAVAILABLE' }) };
  if (useModel && settings.backgroundProvider) {
    try {
      const prompt = currentTitle ? buildDynamicRetitlePrompt(currentTitle, messages) : buildFirstPrompt(messages[0]);
      const raw = await callProvider(store, settings.backgroundProvider, prompt, signal ?? AbortSignal.timeout(24_000));
      if (typeof raw !== 'string') throw new PluginError('PROVIDER_OUTPUT_INVALID', 'The model did not return title text.');
      const line = raw.trim();
      if (currentTitle && line === currentTitle) return { title: currentTitle, source: 'llm' };
      const parsed = line.includes('\n') ? undefined : parseTypeAndTheme(line);
      const message = currentTitle ? messages.join('\n') || currentTitle : messages[0];
      const title = parsed && assembleSessionTitle(parsed.type, parsed.theme, settings.locale, message, settings.maxBytes);
      if (title) return { title, source: 'llm' };
      throw new PluginError('PROVIDER_OUTPUT_INVALID', 'The model did not return a valid type and theme.');
    } catch (error) {
      const fallback = currentTitle ? { title: currentTitle, source: 'heuristic' } : heuristicSuggestion(settings, messages[0]);
      return { ...fallback, providerError: error instanceof PluginError ? error.code : 'PROVIDER_FAILED' };
    }
  }
  if (currentTitle) return {
    title: currentTitle, source: 'heuristic', ...(useModel && { providerError: 'PROVIDER_UNCONFIGURED' }),
  };
  return { ...heuristicSuggestion(settings, messages[0]), ...(useModel && { providerError: 'PROVIDER_UNCONFIGURED' }) };
}
