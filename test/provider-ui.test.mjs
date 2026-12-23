import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { transform } from 'esbuild';
import test from 'node:test';
import { PROVIDER_PRESETS } from '../src/core/provider.mjs';
import { assembleSessionTitle } from '../src/core/title-engine.mjs';

const i18nSource = await readFile(new URL('../ui/src/i18n.ts', import.meta.url), 'utf8');
const i18nCode = (await transform(i18nSource, { loader: 'ts', format: 'cjs' })).code;

function panelI18n(context, navigator = { language: 'zh-CN' }, storage) {
  const module = { exports: {} };
  runInNewContext(i18nCode, { module, navigator, ...(storage && { localStorage: storage }) });
  const { detectLanguage, persistLanguage, createTranslator, ToolError } = module.exports;
  const { locale, setCopy, ...translator } = createTranslator(detectLanguage(navigator));
  Object.assign(context, translator, { uiLanguage: locale, persistLanguage, ToolError,
    setCopy(node, copy, attribute) {
      // Older focused unit fixtures use plain objects as elements.
      if (attribute) {
        node.getAttribute ??= name => node.attributes?.[name] ?? null;
        node.setAttribute ??= (name, value) => { node[name] = value; };
      }
      setCopy(node, copy, attribute);
    },
  });
}

function runPanelSnippet(code, context) {
  panelI18n(context);
  return runInNewContext(code, context);
}

test('UI model and effort selections follow engine and vendor changes and preserve saved values', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const functions = source.slice(source.indexOf('function providerInput('), source.indexOf('function updateProviderSummary('));
  const handlers = source.slice(source.indexOf("providerInput('kind').addEventListener('change'"), source.indexOf("providerForm.addEventListener('input'"));
  const apiHandlers = source.slice(source.indexOf("get('toggle-key-visibility').addEventListener"), source.indexOf("get('clear-key').addEventListener"));
  const code = (await transform([functions, handlers, apiHandlers].join('\n'), { loader: 'ts', format: 'cjs' })).code;
  class Option { constructor(label, value) { this.label = label; this.value = value; } }
  class Field {
    value = ''; hidden = false; disabled = false; options = []; handlers = {}; dataset = {}; attributes = {};
    replaceChildren(...options) { this.options = options; this.value = options[0]?.value ?? ''; }
    add(option) { this.options.push(option); }
    addEventListener(event, handler) { this.handlers[event] = handler; }
    setAttribute(name, value) { this.attributes[name] = value; }
    change() { this.handlers.change(); }
  }
  const fields = Object.fromEntries(['kind', 'vendor', 'modelChoice', 'model', 'effort', 'apiKey', 'apiKeyEnv', 'baseUrl'].map(name => [name, new Field()]));
  const nodes = Object.fromEntries(['custom-model-field', 'refresh-models', 'base-url', 'vendor-field', 'key-field', 'advanced',
    'clear-key', 'key-status', 'fetch-api-models', 'toggle-key-visibility', 'test-result'].map(name => [name, new Field()]));
  const vendors = PROVIDER_PRESETS.vendors;
  let requested;
  let response = { ok: true, models: [{ id: 'z', label: 'Z' }, { id: 'a', label: 'A' }, { id: 'gemini-2.5-flash', label: 'Duplicate' }] };
  const context = { Option, URL, updateControls() {}, perform: fn => fn(),
    call: async (name, args) => { requested = { name, args }; return response; },
    providerForm: { elements: { namedItem: name => fields[name] } }, get: name => nodes[name],
    data: { settings: { hasApiKey: true }, providerCatalog: { providers: {
      'agy-cli': { installed: true, models: PROVIDER_PRESETS.agyModels, efforts: PROVIDER_PRESETS.cliEfforts },
      'codex-cli': { installed: true, models: PROVIDER_PRESETS.codexModels, efforts: PROVIDER_PRESETS.cliEfforts },
      'dsh-cli': { installed: true, models: PROVIDER_PRESETS.dshModels, efforts: PROVIDER_PRESETS.dshEfforts },
      'openai-compatible': { models: [], efforts: PROVIDER_PRESETS.apiEfforts },
      'anthropic-messages': { models: [], efforts: PROVIDER_PRESETS.apiEfforts },
      'google-gemini': { models: [], efforts: PROVIDER_PRESETS.apiEfforts },
    }, vendors } } };
  runPanelSnippet(code, context);
  for (const kind of ['agy-cli', 'codex-cli', 'dsh-cli']) {
    fields.kind.value = kind; fields.kind.change();
    assert.equal(fields.modelChoice.value, ''); assert.equal(fields.effort.value, '');
    assert.equal(fields.modelChoice.disabled, false);
    assert.deepEqual(JSON.parse(JSON.stringify(context.readProvider())), { kind, model: '', effort: '' });
    fields.kind.value = '';
    assert.equal(context.preselectProvider(), true);
    assert.equal(fields.kind.value, kind);
    context.data.providerCatalog.providers[kind].installed = false;
  }
  fields.kind.value = '';
  assert.equal(context.preselectProvider(), true);
  assert.equal(fields.kind.value, 'openai-compatible');
  assert.equal(fields.vendor.value, 'deepseek');
  fields.kind.value = 'openai-compatible'; fields.vendor.value = 'deepseek'; fields.kind.change();
  assert.equal(fields.modelChoice.value, 'deepseek-chat'); assert.equal(fields.effort.value, '');
  fields.vendor.value = 'openai'; fields.vendor.change();
  assert.equal(fields.modelChoice.value, 'gpt-4o-mini'); assert.equal(fields.baseUrl.value, 'https://api.openai.com/v1');
  fields.apiKey.value = 'draft-key';
  fields.baseUrl.value = 'https://api.openai.com/v1/chat/completions/';
  fields.baseUrl.handlers.input();
  assert.equal(fields.apiKeyEnv.value, 'OPENAI_API_KEY');
  fields.apiKey.value = 'draft-key';
  fields.baseUrl.value = 'https://api.openai.com/another-tenant';
  fields.baseUrl.handlers.input();
  assert.equal(fields.vendor.value, 'custom');
  assert.equal(fields.apiKeyEnv.value, '');
  assert.equal(fields.apiKey.value, '');
  assert.equal(context.readProvider().model, 'gpt-4o-mini');
  fields.apiKeyEnv.value = 'CUSTOM_KEY';
  fields.baseUrl.value += '-changed';
  fields.baseUrl.handlers.input();
  assert.equal(fields.apiKeyEnv.value, '');
  context.renderModels('old-custom'); context.renderEfforts('high');
  assert.equal(fields.modelChoice.value, '__custom__'); assert.equal(fields.model.value, 'old-custom');
  assert.equal(nodes['custom-model-field'].hidden, false); assert.equal(context.readProvider().effort, 'high');
  for (const [kind, first, custom] of [
    ['anthropic-messages', 'anthropic', 'custom-anthropic'], ['google-gemini', 'google-ai-studio', 'custom-gemini'],
  ]) {
    fields.kind.value = kind;
    fields.kind.change();
    assert.deepEqual(fields.vendor.options.map(option => option.value), vendors.filter(vendor => vendor.kind === kind).map(vendor => vendor.id));
    assert.equal(fields.vendor.value, first);
    assert.equal(fields.apiKeyEnv.value, vendors.find(vendor => vendor.id === first).apiKeyEnv);
    assert.equal(nodes['fetch-api-models'].hidden, false);
    const model = fields.modelChoice.value;
    fields.apiKey.value = 'draft-only';
    nodes['toggle-key-visibility'].handlers.click();
    assert.equal(fields.apiKey.type, 'text');
    assert.equal(nodes['toggle-key-visibility'].attributes['aria-label'], '隐藏密钥');
    assert.equal(Object.hasOwn(nodes['toggle-key-visibility'].attributes, 'aria-pressed'), false);
    assert.equal(fields.apiKey.value, 'draft-only');
    nodes['toggle-key-visibility'].handlers.click();
    assert.equal(fields.apiKey.type, 'password');
    nodes['toggle-key-visibility'].handlers.click();
    fields.baseUrl.value = 'https://custom.example/v1';
    fields.baseUrl.handlers.input();
    assert.equal(fields.vendor.value, custom);
    assert.equal(fields.apiKey.value, '');
    assert.equal(fields.apiKey.type, 'password');
    assert.equal(context.readProvider().model, model);
  }
  fields.vendor.value = 'google-ai-studio';
  fields.vendor.change();
  fields.effort.value = 'low';
  fields.apiKey.value = 'draft-only';
  fields.modelChoice.value = '__custom__';
  await nodes['fetch-api-models'].handlers.click();
  assert.equal(requested.name, 'app_fetch_provider_models');
  assert.equal(requested.args.provider.kind, 'google-gemini');
  assert.equal(requested.args.apiKey, 'draft-only');
  assert.deepEqual(fields.modelChoice.options.map(option => option.value), ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'a', 'z', '__custom__']);
  assert.equal(fields.modelChoice.value, 'z');
  assert.equal(fields.apiKey.value, 'draft-only');
  assert.equal(fields.effort.value, 'low');
  assert.equal(nodes['test-result'].textContent, '已拉取 3 个可用模型');
  fields.modelChoice.value = '__custom__';
  fields.model.value = 'manually-entered-id';
  await nodes['fetch-api-models'].handlers.click();
  assert.equal(context.readProvider().model, 'manually-entered-id');
  response = { ok: false, code: 'PROVIDER_HTTP_ERROR', httpStatus: 429, message: '服务繁忙或额度用完（HTTP 429）' };
  await nodes['fetch-api-models'].handlers.click();
  assert.match(nodes['test-result'].textContent, /额度用完/);
  fields.kind.value = 'agy-cli';
  fields.kind.change();
  assert.equal(nodes['fetch-api-models'].hidden, true);
});

test('history selection, authorization message and save-and-enable actions work', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const snippets = [
    part('function matchesFilter(', 'function renderRows('),
    part("selectAll.addEventListener('change'", "providerInput('kind').addEventListener"),
    part('async function saveProvider(', "get('refresh').addEventListener"),
    part("get('authorize').addEventListener", "filter.addEventListener"),
    part("get('preview').addEventListener", "applyButton.addEventListener"),
  ].join('\n');
  const code = (await transform(snippets, { loader: 'ts', format: 'cjs' })).code;
  const handlers = {};
  const nodes = new Proxy({}, { get: (target, id) => target[id] ??= { addEventListener: (name, fn) => { handlers[`${id}:${name}`] = fn; } } });
  let sent, args, saved, message;
  const calls = [], rendered = [], notices = [];
  const drafts = new Map();
  const checks = [false, false].map(() => ({ checked: false, dispatchEvent() {} }));
  const context = {
    get: id => nodes[id],
    selectAll: { checked: true, addEventListener: (name, fn) => { handlers[`all:${name}`] = fn; } },
    rows: { querySelectorAll: () => checks }, Event: class {},
    updateControls() {}, perform: fn => fn(),
    app: { async sendMessage(value) { sent = value; return {}; } },
    notice(copy) { message = copy?.(); notices.push(message); },
    providerForm: { addEventListener: (name, fn) => { handlers[`form:${name}`] = fn; } },
    readProvider: () => ({ kind: 'dsh-cli', model: 'model', effort: 'off' }),
    providerInput: () => ({ value: '' }),
    previewUsesModel: { checked: true }, filter: { value: 'unformatted' },
    data: { settings: { mode: 'zero-config' }, ls: {} }, preview: undefined,
    call: async (name, input) => {
      if (name === 'app_update_settings') { saved = input; return { ...input.settings }; }
      args = input;
      calls.push(input);
      const items = [
        { conversationId: 'a', title: 'old', suggestedTitle: 'new', locked: false },
        { conversationId: 'b', title: 'same', suggestedTitle: 'same', locked: false },
        { conversationId: 'c', title: 'old', suggestedTitle: 'new', locked: true },
      ];
      const page = input.useModel ? input.conversationIds ? [items[0], items[2]] : items.slice(0, 2) : items;
      return { items: page, candidateIds: input.conversationIds ? undefined : ['a', 'b', 'deleted-1', 'deleted-2', 'deleted-3', 'deleted-4', 'deleted-5', 'deleted-6', 'c'],
        modelFailureCount: 0, ls: { connected: true } };
    },
    renderSettings() {}, renderDashboard() { rendered.push(context.preview.length); }, resetPreview() { drafts.clear(); }, drafts,
    selectedItems: () => [...drafts.values()].filter(draft => draft.selected),
  };
  runPanelSnippet(code, context);
  handlers['all:change']();
  assert.deepEqual(checks.map(check => check.checked), [true, true]);
  context.selectAll.checked = false;
  handlers['all:change']();
  assert.deepEqual(checks.map(check => check.checked), [false, false]);
  await handlers['authorize:click']();
  assert.equal(sent.role, 'user');
  assert.match(sent.content[0].text, /run_command.*--cache-ls/);
  assert.match(sent.content[0].text, /执行一次.*如果命令失败请说明原因/);
  assert.match(message, /完成后将自动刷新/);
  await handlers['save-and-enable:click']();
  assert.equal(saved.settings.mode, 'background');
  assert.equal(saved.settings.backgroundProvider.kind, 'dsh-cli');
  await handlers['preview:click']();
  assert.equal(args.useModel, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { filter: 'unformatted', useModel: true, offset: 0, limit: 8 },
    { useModel: true, conversationIds: ['c'] },
  ]);
  assert.deepEqual(rendered, [2, 2]);
  assert.deepEqual(Array.from(context.preview, row => row.conversationId), ['a', 'b']);
  assert.deepEqual([...drafts.values()].map(draft => draft.selected), [true, false]);
  assert.ok(notices.some(value => value.includes('2 / 9')));
  assert.match(message, /自动勾选 1 条/);
  context.previewUsesModel.checked = false;
  await handlers['preview:click']();
  assert.equal(args.limit, 50);
  assert.equal(args.offset, 0);
  assert.match(message, /当前使用本地规则快速提取/);
});

test('configured engine defaults model preview on until the user changes it', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const code = (await transform(source.slice(source.indexOf('function renderSettings('), source.indexOf('function renderDashboard(')), { loader: 'ts', format: 'cjs' })).code;
  const nodes = { 'key-status': {}, 'clear-key': {} };
  const context = {
    data: { settings: { enabled: true, backgroundProvider: { kind: 'dsh-cli' }, hasApiKey: false } },
    enabled: {}, switches: { querySelectorAll: () => [] }, HTMLInputElement: class {},
    providerInput: () => ({ value: '' }), get: id => nodes[id], updateProviderSummary() {},
    previewUsesModel: { checked: false }, modelChoiceTouched: false, apiKinds: [],
  };
  runPanelSnippet(code, context);
  context.renderSettings(false);
  assert.equal(context.previewUsesModel.checked, true);
  context.modelChoiceTouched = true;
  context.previewUsesModel.checked = false;
  context.renderSettings(false);
  assert.equal(context.previewUsesModel.checked, false);
  context.data.settings.backgroundProvider = null;
  context.previewUsesModel.checked = true;
  context.renderSettings(false);
  assert.equal(context.previewUsesModel.checked, false);
});

test('busy history controls disable every inline editor and checkbox without clearing selection', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const controls = source.slice(source.indexOf('function updateControls('), source.indexOf('async function perform('));
  const matches = source.slice(source.indexOf('function matchesFilter('), source.indexOf('function renderRows('));
  const code = (await transform(controls + matches, { loader: 'ts', format: 'cjs' })).code;
  const text = { dataset: {}, disabled: false };
  const check = { dataset: { unavailable: 'false' }, checked: true, disabled: false };
  const locked = { dataset: { unavailable: 'true' }, checked: false, disabled: true };
  const selectAll = {};
  const previewButton = {};
  const connectionButton = () => ({ setAttribute(name, value) { this[name] = value; } });
  const connections = { authorize: connectionButton(), recheck: connectionButton() };
  const unlock = { dataset: { requiresConnection: 'true' } };
  const restore = { dataset: { requiresConnection: 'true', unavailable: 'true' } };
  const context = {
    busy: true, selectAll, switches: {}, enabled: {}, providerFields: {}, options: {}, applyButton: {}, undoButton: {},
    data: { settings: {}, ls: { connected: true }, lastBatch: { id: 'b', count: 1 } },
    rollbackArmed: true, armedBatchId: 'a', previewUsesModel: {},
    get: id => id === 'preview' ? previewButton : connections[id] ?? {}, historyEnabled: () => true, selectedItems: () => ['selected'],
    filter: { value: 'unformatted' },
    providerInput: () => ({ value: '' }),
    rows: { querySelectorAll: selector => ({ button: [unlock, restore], 'input[type="checkbox"]': [check, locked] }[selector] ?? [text, check, locked]) },
  };
  runPanelSnippet(code, context);
  context.updateControls();
  assert.ok([selectAll, text, check, locked].every(input => input.disabled));
  assert.equal(previewButton.disabled, true);
  assert.ok(Object.values(connections).every(button => button['aria-disabled'] === 'true'));
  assert.equal(context.rollbackArmed, false);
  assert.equal(context.armedBatchId, undefined);
  assert.equal(check.checked, true);
  context.busy = false;
  context.updateControls();
  assert.ok([selectAll, text, check].every(input => !input.disabled));
  assert.ok(Object.values(connections).every(button => button['aria-disabled'] === 'false'));
  assert.equal(unlock.disabled, false);
  assert.equal(restore.disabled, true);
  context.data.ls.connected = false;
  context.updateControls();
  assert.equal(unlock.disabled, true);
  context.data.ls.connected = true;
  assert.equal(locked.disabled, true);
  const conversations = [
    { id: 'untidy', formatted: false, locked: false },
    { id: 'tidy', formatted: true, locked: false },
    { id: 'locked-untidy', formatted: false, locked: true },
    { id: 'locked-tidy', formatted: true, locked: true },
  ];
  for (const [filter, expected] of [
    ['unformatted', ['untidy']],
    ['locked', ['locked-untidy', 'locked-tidy']],
    ['all', ['untidy', 'tidy']],
  ]) {
    context.filter.value = filter;
    context.updateControls();
    assert.deepEqual(conversations.filter(context.matchesFilter).map(row => row.id), expected);
    assert.equal(previewButton.disabled, filter === 'locked');
  }
});

test('visible, idle panel rechecks without rebuilding drafts and stops polling after recovery', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const recovery = source.slice(source.indexOf('const connectionReasons'), source.indexOf('function renderDashboard('));
  const listeners = source.slice(source.indexOf("window.addEventListener('focus'"), source.lastIndexOf('void start()'));
  const { code } = await transform(recovery + listeners, { loader: 'ts' });
  const events = {};
  const callbacks = new Map();
  const notices = [];
  const input = { value: '未提交的标题', selectionStart: 2 };
  const data = { ls: { connected: false, code: 'LS_ENV_MISSING', indexStatus: 'ok' }, conversations: [{}] };
  const preview = [{}];
  const drafts = new Map([['session-a', { title: input.value, selected: true }]]);
  const detail = { contains: () => false };
  const nodes = { connection: { dataset: {} }, 'connection-detail': detail, authorize: {},
    'connection-reason': {}, 'connection-repair': {}, 'index-diagnosis': {} };
  let checks = 0;
  let updates = 0;
  let nextStatus = () => ({ connected: false, code: 'LS_AUTH_FAILED' });
  const listen = (event, callback) => { events[event] = callback; };
  const context = {
    data, preview, drafts, checkingConnection: false, connectionTimer: undefined, busy: false,
    document: { hidden: false, activeElement: input, addEventListener: listen },
    window: { addEventListener: listen, clearInterval: id => callbacks.delete(id), setInterval(callback, interval) {
      assert.equal(interval, 3000);
      callbacks.set(1, callback);
      return 1;
    } },
    app: { getHostCapabilities: () => ({ message: {} }) }, get: id => nodes[id],
    notice: copy => notices.push(copy?.()), updateControls: () => { updates += 1; },
    restoreFocus: () => assert.fail('Focus should remain in the draft input'),
    call: name => { assert.equal(name, 'app_get_connection_status'); checks += 1; return nextStatus(); },
  };
  runPanelSnippet(code, context);
  context.renderConnection();
  assert.equal(detail.hidden, false);
  assert.match(nodes['connection-reason'].textContent, /尚未取得/);
  const tick = callbacks.get(1);
  context.document.hidden = true;
  await events.visibilitychange();
  context.document.hidden = false;
  context.busy = true;
  await tick();
  assert.equal(checks, 0);

  context.busy = false;
  await tick();
  assert.equal(data.ls.code, 'LS_AUTH_FAILED');
  assert.equal(data.ls.indexStatus, 'ok');
  assert.match(nodes['connection-reason'].textContent, /拒绝/);
  assert.equal(updates, 0);
  let finish;
  nextStatus = () => new Promise(resolve => { finish = resolve; });
  const recheck = events.focus();
  await events.visibilitychange();
  assert.equal(checks, 2);
  finish({ connected: true });
  await recheck;
  assert.equal(data.ls.connected, true);
  assert.equal(detail.hidden, true);
  assert.equal(updates, 1);
  assert.equal(callbacks.size, 0);
  assert.deepEqual(notices, ['写入通道已自动恢复']);
  assert.equal(context.document.activeElement, input);
  assert.equal(input.selectionStart, 2);
  assert.equal(context.preview, preview);
  assert.equal(drafts.get('session-a').title, '未提交的标题');
  await events.focus();
  assert.equal(checks, 2);

  const authorize = nodes.authorize;
  context.document.activeElement = authorize;
  detail.contains = element => element === authorize;
  context.restoreFocus = active => {
    assert.equal(active, authorize);
    context.document.activeElement = input;
  };
  context.preview = undefined;
  context.data = { ls: { connected: false, code: 'LS_BRIDGE_EXPIRED', indexStatus: 'missing' }, conversations: [] };
  const online = { ls: { connected: true }, conversations: [{ conversationId: 'live' }] };
  const requested = [];
  context.call = async name => {
    requested.push(name);
    return name === 'app_get_dashboard' ? online : online.ls;
  };
  context.reconcilePreview = rows => assert.equal(rows, online.conversations);
  context.renderDashboard = () => context.renderConnection();
  context.renderConnection();
  await events.focus();
  assert.deepEqual(requested, ['app_get_connection_status', 'app_get_dashboard']);
  assert.equal(context.data, online);
  assert.equal(context.document.activeElement, input);
  assert.equal(callbacks.size, 0);
});

test('panel names disconnection causes and renders index failures in the empty history state', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const { code } = await transform([
    part('const connectionReasons', 'function renderDashboard('),
    part('function matchesFilter(', 'function showResults('),
  ].join('\n'), { loader: 'ts' });
  const nodes = { connection: { dataset: {} }, authorize: {}, 'connection-detail': {},
    'connection-reason': {}, 'connection-repair': {}, 'index-diagnosis': {} };
  const cell = {};
  const data = { ls: { connected: false }, conversations: [] };
  const context = {
    data, document: {}, connectionTimer: undefined, preview: undefined, filter: { value: 'all' },
    window: { setInterval: () => 1 }, app: { getHostCapabilities: () => ({}) },
    get: id => nodes[id], rows: { replaceChildren() {}, insertRow: () => ({ insertCell: () => cell }) },
    updateControls() {},
  };
  runPanelSnippet(code, context);
  for (const [code, reason] of [
    ['LS_ENV_MISSING', /尚未取得/], ['LS_BRIDGE_EXPIRED', /过期/],
    ['LS_AUTH_FAILED', /拒绝/], ['LS_UNREACHABLE', /无法连接/],
  ]) {
    data.ls.code = code;
    context.renderConnection();
    assert.match(nodes['connection-reason'].textContent, reason);
    assert.match(nodes['connection-repair'].textContent, /bin\/agy-title-cli\.mjs --cache-ls/);
  }
  for (const [status, reason] of [
    ['missing', /找不到/], ['permission_denied', /没有权限/],
    ['incompatible', /格式不兼容/], ['unreadable', /无法读取/],
  ]) {
    data.ls.indexStatus = status;
    context.renderConnection();
    context.renderRows();
    assert.equal(nodes['index-diagnosis'].hidden, false);
    assert.match(cell.textContent, reason);
    assert.equal(cell.textContent, nodes['index-diagnosis'].textContent);
  }
  data.ls.indexStatus = 'ok';
  context.renderConnection();
  context.renderRows();
  assert.equal(nodes['index-diagnosis'].hidden, true);
  assert.match(cell.textContent, /没有会话/);
});

test('refresh and recheck reconcile history previews and recheck preserves provider edits', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const snippet = source.slice(source.indexOf("get('refresh').addEventListener"), source.indexOf("get('authorize').addEventListener"));
  const code = (await transform(snippet, { loader: 'ts', format: 'cjs' })).code;
  for (const action of ['refresh', 'recheck']) {
    const handlers = {};
    const original = ['kept', 'locked', 'changed', 'deleted'].map(conversationId => ({
      conversationId, title: 'old', locked: false, suggestedTitle: 'generated', source: 'llm', providerError: 'previous error',
    }));
    const draft = { title: 'user edit', selected: true };
    const drafts = new Map(original.map(row => [row.conversationId, draft]));
    const current = [
      { ...original[0], suggestedTitle: 'refreshed', source: 'heuristic', providerError: undefined, previousTitle: 'older' },
      { ...original[1], locked: true },
      { ...original[2], title: 'externally edited' },
    ];
    const dashboard = { conversations: current, ls: { connected: true } };
    const rendered = [];
    const context = {
      get: id => ({ addEventListener: (_event, handler) => { handlers[id] = handler; } }),
      perform: fn => fn(), call: async () => dashboard, data: undefined, preview: original,
      drafts, rollbackArmed: true, armedBatchId: 'previous', renderDashboard: (refreshProvider = true) => rendered.push(refreshProvider), notice() {},
    };
    runPanelSnippet(code, context);
    await handlers[action]();
    assert.equal(context.rollbackArmed, false);
    assert.deepEqual(Array.from(context.preview, row => ({ ...row })), [{ ...original[0], previousTitle: 'older' }]);
    assert.deepEqual([...drafts.keys()], ['kept']);
    assert.equal(drafts.get('kept'), draft);
    assert.equal(rendered[0], action === 'refresh');
    dashboard.conversations = [];
    await handlers[action]();
    assert.equal(context.preview, undefined);
    assert.equal(drafts.size, 0);
  }
});

test('history actions clear old item results and a failed preview discards partial suggestions', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const snippets = [
    part('function matchesFilter(', 'function renderRows('),
    part('function resetPreview(', 'const savePolicy'),
    part("get('refresh').addEventListener", 'applyButton.addEventListener'),
  ];
  const code = (await transform(snippets.join('\n'), { loader: 'ts', format: 'cjs' })).code;
  const handlers = {};
  const list = { hidden: false, items: ['stale'], replaceChildren() { this.items = []; } };
  const assertResultsCleared = () => {
    assert.equal(list.hidden, true);
    assert.deepEqual(list.items, []);
  };
  const stale = { conversationId: 'stale', title: 'old title', suggestedTitle: 'old suggestion' };
  const partial = { conversationId: 'partial', title: 'old title', suggestedTitle: 'new suggestion' };
  const dashboard = { conversations: [stale], ls: { connected: true } };
  const failure = new Error('second preview page failed');
  const rendered = [];
  let pages = 0;
  const context = {
    get: id => id === 'item-results' ? list : { addEventListener: (_name, handler) => { handlers[id] = handler; } },
    filter: { value: 'unformatted', addEventListener: (_name, handler) => { handlers.filter = handler; } },
    perform: fn => fn(), data: dashboard, preview: [stale], drafts: new Map([[stale.conversationId, { selected: true }]]),
    previewUsesModel: { checked: true }, rollbackArmed: false, armedBatchId: undefined, notice() {},
    renderRows: assertResultsCleared,
    renderDashboard: refreshProvider => rendered.push({ refreshProvider, preview: context.preview }),
    call: async name => {
      assertResultsCleared();
      if (name === 'app_get_dashboard') return dashboard;
      assert.equal(name, 'app_preview_history');
      if (++pages === 2) throw failure;
      return { items: [partial], candidateIds: ['partial', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], ls: dashboard.ls };
    },
  };
  runPanelSnippet(code, context);
  await assert.rejects(handlers.preview(), error => error === failure);
  assert.equal(pages, 2);
  assert.equal(context.preview, undefined);
  assert.equal(context.drafts.size, 0);
  assert.deepEqual(rendered.map(entry => entry.refreshProvider), [false, false]);
  assert.deepEqual(Array.from(rendered[0].preview), [partial]);
  assert.equal(rendered[1].preview, undefined);
  for (const action of ['filter', 'refresh', 'recheck']) {
    list.hidden = false;
    list.items = ['stale'];
    await handlers[action]();
    assertResultsCleared();
  }
});

test('tabs support roving keyboard focus and API environment settings are disclosed on demand', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const snippets = [
    part('function providerInput(', 'function updateProviderSummary('),
    part('function initTabs(', 'function initLanguage('),
    part("get('toggle-provider-advanced')?.addEventListener", 'initLanguage();'),
    'initTabs();',
  ];
  const code = (await transform(snippets.join('\n'), { loader: 'ts', format: 'cjs' })).code;
  const element = (attributes = {}) => ({
    handlers: {}, attributes, hidden: false,
    addEventListener(name, handler) { this.handlers[name] = handler; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    getAttribute(name) { return this.attributes[name]; },
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
  });
  const nodes = Object.fromEntries([
    'policy', 'history', 'provider-advanced-toggle-row', 'toggle-provider-advanced', 'advanced', 'custom-model-field',
    'refresh-models', 'base-url', 'vendor-field', 'key-field', 'fetch-api-models', 'key-status', 'clear-key',
  ].map(id => [id, element()]));
  const indicatorStyle = new Map();
  const views = {
    dataset: {},
    style: { setProperty: (name, value) => indicatorStyle.set(name, value) },
  };
  const tabs = ['policy', 'history'].map((view, index) => ({
    ...element({ 'aria-selected': String(index === 0) }), dataset: { view },
    offsetLeft: index * 92, offsetWidth: 88 + index * 44,
    closest: selector => selector === '.views' ? views : null,
    focus() { focusedTab = this; },
  }));
  let focusedTab, resize, observeResize;
  const observed = [];
  const fields = { kind: { value: 'openai-compatible' }, modelChoice: { value: '' }, apiKeyEnv: { value: 'DEEPSEEK_API_KEY' } };
  const context = {
    document: { querySelectorAll: () => tabs }, get: id => nodes[id], data: undefined,
    window: { addEventListener: (name, handler) => { if (name === 'resize') resize = handler; } },
    ResizeObserver: class {
      constructor(callback) { observeResize = callback; }
      observe(node) { observed.push(node); }
    },
    providerForm: { elements: { namedItem: name => fields[name] } },
  };
  runPanelSnippet(code, context);
  const assertActiveTab = active => {
    assert.equal(views.dataset.tabIndicator, 'ready');
    assert.equal(indicatorStyle.get('--tab-x'), `${tabs[active].offsetLeft}px`);
    assert.equal(indicatorStyle.get('--tab-w'), `${tabs[active].offsetWidth}px`);
    tabs.forEach((tab, index) => {
      assert.equal(tab.getAttribute('aria-selected'), String(index === active));
      assert.equal(tab.tabIndex, index === active ? 0 : -1);
      const panel = nodes[tab.dataset.view];
      assert.equal(panel.hidden, index !== active);
      assert.equal(panel.getAttribute('tabindex'), index === active ? '0' : undefined);
    });
  };
  assertActiveTab(0);
  for (const [from, key, to] of [
    [0, 'ArrowRight', 1], [1, 'ArrowLeft', 0], [0, 'ArrowLeft', 1], [1, 'ArrowRight', 0], [0, 'End', 1], [1, 'Home', 0],
  ]) {
    let prevented = false;
    tabs[from].handlers.keydown({ key, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assertActiveTab(to);
    assert.equal(focusedTab, tabs[to]);
  }
  tabs[1].handlers.click();
  assertActiveTab(1);
  assert.deepEqual(observed, [views, ...tabs]);
  tabs[1].offsetLeft = 100;
  resize();
  assertActiveTab(1);
  tabs[1].offsetWidth = 140;
  observeResize();
  assertActiveTab(1);

  const toggle = nodes['toggle-provider-advanced'];
  const assertDisclosure = (api, expanded) => {
    assert.equal(nodes['provider-advanced-toggle-row'].hidden, !api);
    assert.equal(nodes.advanced.hidden, !expanded);
    assert.equal(toggle.getAttribute('aria-expanded'), String(expanded));
  };
  context.providerVisibility();
  assertDisclosure(true, false);
  toggle.handlers.click();
  assertDisclosure(true, true);
  toggle.handlers.click();
  assertDisclosure(true, false);
  toggle.handlers.click();
  fields.kind.value = 'agy-cli';
  context.providerVisibility();
  assertDisclosure(false, false);
  fields.kind.value = 'openai-compatible';
  context.providerVisibility();
  assertDisclosure(true, false);
});

test('title preview uses localized engine prefixes and an actual UTF-8 byte budget', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const code = (await transform(source.slice(source.indexOf('function utf8Bytes('), source.indexOf('function providerInput(')), { loader: 'ts' })).code;
  const nodes = Object.fromEntries(['preview-type-tag', 'preview-sample-text', 'preview-byte-budget'].map(id => [id, {}]));
  const locale = { value: 'auto' };
  const budget = { valueAsNumber: 80 };
  const context = {
    TextEncoder, get: id => nodes[id],
    switches: { querySelector: selector => selector === '[name="locale"]' ? locale : budget },
  };
  runPanelSnippet(code, context);
  assert.doesNotThrow(() => context.updateTitlePreview());
  context.document = {};
  for (const [language, entered, prefix, theme, max] of [
    ['auto', 80, '🎨 设计｜', '重构会话命名工作台界面', 80],
    ['zh', 24, '🎨 设计｜', '重构会', 24],
    ['en', 24, '🎨 Design｜', 'Refactor s', 24],
    ['en', 31, '🎨 Design｜', 'Refactor session', 31],
    ['en', 37, '🎨 Design｜', 'Refactor session title', 37],
    ['en', NaN, '🎨 Design｜', 'Refactor session title workbench', 80],
    ['auto', 100, '🎨 设计｜', '重构会话命名工作台界面', 80],
    ['zh', 12, '🎨 设计｜', '重构会', 24],
  ]) {
    locale.value = language;
    budget.valueAsNumber = entered;
    context.updateTitlePreview();
    assert.equal(nodes['preview-type-tag'].textContent, prefix);
    assert.equal(nodes['preview-sample-text'].textContent, theme);
    if (language === 'en') {
      assert.equal(prefix + theme, assembleSessionTitle('design', 'Refactor session title workbench', 'en', undefined, max));
    }
    const bytes = Buffer.byteLength(prefix + theme);
    assert.ok(bytes <= max);
    assert.equal(nodes['preview-byte-budget'].textContent, `${bytes} / ${max} B`);
  }
  assert.equal(context.truncateUtf8('A🎨B', 4), 'A');
  assert.equal(context.truncateUtf8('A🎨B', 5), 'A🎨');
});

test('completed apply and rollback clear drafts and keep results when dashboard reload fails', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const code = (await transform([
    part('function showResults(', 'const savePolicy'),
    part('function hideResults(', 'function reconcilePreview('),
    part('applyButton.addEventListener', 'function initTabs('),
  ].join('\n'), { loader: 'ts' })).code;
  for (const [action, tool, resultKey, verb] of [
    ['apply', 'app_apply_retitles', 'updated', '已应用'],
    ['undo', 'app_rollback_batch', 'restored', '已恢复'],
  ]) {
    let click;
    const row = { conversationId: 'row', title: 'old' };
    const list = { hidden: false, children: ['stale'], replaceChildren() { this.children = []; }, append(node) { this.children.push(node); } };
    const result = { conversationId: row.conversationId, title: 'new', [resultKey]: true };
    const calls = [], notices = [], renders = [];
    const button = { addEventListener: (_event, handler) => { click = handler; } };
    const context = {
      Error, get: () => list, document: { createElement: () => ({}) },
      applyButton: action === 'apply' ? button : { addEventListener() {} },
      undoButton: action === 'undo' ? button : { addEventListener() {} },
      perform: fn => fn(), updateControls() {}, busy: false, rollbackArmed: true, armedBatchId: 'previous', selectedItems: () => [row],
      data: { conversations: [row], lastBatch: { id: 'newer', count: 1 } }, preview: [row],
      drafts: new Map([[row.conversationId, { selected: true }]]),
      renderDashboard: refreshProvider => renders.push(refreshProvider),
      notice: (copy, error) => notices.push([copy?.(), error]),
      call: async name => {
        calls.push(name);
        if (name === tool) return { results: [result] };
        assert.equal(context.preview, undefined);
        assert.equal(context.drafts.size, 0);
        assert.equal(list.children[0].textContent, `new · ${verb}`);
        throw new Error('dashboard unavailable');
      },
    };
    runPanelSnippet(code, context);
    if (action === 'undo') {
      await click();
      assert.deepEqual(calls, []);
      assert.equal(context.armedBatchId, 'newer');
    }
    await click();
    assert.deepEqual(calls, [tool, 'app_get_dashboard']);
    assert.deepEqual(renders, [false]);
    assert.equal(context.rollbackArmed, false);
    assert.equal(list.hidden, false);
    assert.deepEqual(notices.at(-1), ['已执行操作，但刷新列表失败：操作失败，请重试。', true]);
  }
});

test('row lock, row restore and policy save clear old item results before writing', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const code = (await transform([
    part('function matchesFilter(', 'function showResults('),
    part('const savePolicy', "switches.addEventListener('change'"),
    part('function hideResults(', 'function reconcilePreview('),
    'globalThis.savePolicy = savePolicy;',
  ].join('\n'), { loader: 'ts' })).code;
  const created = [];
  const element = () => ({
    dataset: {}, listeners: {}, children: [],
    append(node) { this.children.push(node); },
    addEventListener(name, handler) { this.listeners[name] = handler; },
    replaceChildren() { this.children = []; },
  });
  const list = element();
  const dashboard = {
    conversations: [{ conversationId: 'row', title: 'current', previousTitle: 'previous' }],
    ls: { connected: true }, settings: {},
  };
  const calls = [];
  const context = {
    get: () => list, filter: { value: 'all' }, data: dashboard, preview: undefined, drafts: new Map(),
    document: { createElement() { const node = element(); created.push(node); return node; } },
    rows: { replaceChildren() {}, insertRow: () => ({ insertCell: element }) },
    perform: fn => fn(), updateControls() {}, reconcilePreview() {}, renderDashboard() {}, notice() {},
    call: async name => {
      assert.equal(list.hidden, true);
      assert.deepEqual(list.children, []);
      calls.push(name);
      return name === 'app_get_dashboard' ? dashboard : { title: 'previous' };
    },
  };
  runPanelSnippet(code, context);
  context.renderRows();
  const controls = Object.fromEntries(created.filter(node => node.dataset.focusKey).map(node => [node.dataset.focusKey, node]));
  assert.deepEqual(Object.keys(controls).sort(), ['check:row', 'input:row', 'lock:row', 'restore:row']);
  for (const [action, tool] of [
    [controls['lock:row'].listeners.click, 'app_toggle_lock'],
    [controls['restore:row'].listeners.click, 'app_restore_previous_title'],
    [() => context.savePolicy({ target: { type: 'checkbox', name: 'autoTitle', checked: true } }), 'app_update_settings'],
  ]) {
    list.hidden = false;
    list.children = ['stale'];
    calls.length = 0;
    await action();
    assert.equal(calls[0], tool);
  }
});

test('perform restores displaced focus without moving focus from the body', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const code = (await transform(source.slice(source.indexOf('async function perform('), source.indexOf('function utf8Bytes(')), { loader: 'ts' })).code;
  const body = {};
  const document = { body };
  const element = (focusKey, disabled = false) => ({
    dataset: { focusKey }, isConnected: true,
    matches: selector => selector === ':disabled' && disabled,
    getClientRects: () => [1],
    focus(options) {
      assert.equal(options, undefined);
      document.activeElement = this;
    },
  });
  const original = element('lock:row');
  const replacement = element('lock:row');
  const nextRow = element('lock:next');
  const filter = element();
  const refresh = element();
  const heading = element();
  const ariaBusy = [];
  let rowControl, nextActions, historyControls;
  document.querySelector = selector => selector.startsWith('[data-focus-key')
    ? rowControl : { setAttribute: (_name, value) => ariaBusy.push(value) };
  document.querySelectorAll = selector => {
    assert.equal(selector, '#rows .row-actions button:not(:disabled)');
    return nextActions;
  };
  document.getElementById = id => historyControls[id] ?? null;
  const context = { document, CSS: { escape: value => value }, busy: false, updateControls() {}, notice() {} };
  runPanelSnippet(code, context);
  for (const [initial, available, actions, controls, focusDuringOperation, expected] of [
    [original, replacement, [nextRow], { filter }, body, replacement],
    [original, element('lock:row', true), [nextRow], { filter }, body, nextRow],
    [original, null, [], { filter, refresh }, body, filter],
    [original, null, [], { refresh }, body, refresh],
    [original, null, [], {}, body, heading],
    [original, replacement, [], { filter }, heading, heading],
    [body, null, [nextRow], { filter, refresh }, body, body],
    [null, null, [nextRow], { filter, refresh }, body, body],
  ]) {
    rowControl = available;
    nextActions = actions;
    historyControls = { ...controls, 'history-heading': heading };
    document.activeElement = initial;
    original.isConnected = true;
    await context.perform(async () => {
      original.isConnected = false;
      document.activeElement = focusDuringOperation;
    });
    assert.equal(document.activeElement, expected);
    assert.deepEqual(ariaBusy.splice(0), ['true', 'false']);
  }
  delete context.document;
  await context.perform(async () => {});
});

test('policy saves rerender cleared previews on refresh failure and respect reduced motion', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const snippet = source.slice(source.indexOf('function resetPreview('), source.indexOf("switches.addEventListener('change'"));
  const code = (await transform(snippet + '\nglobalThis.savePolicy = savePolicy;', { loader: 'ts' })).code;
  const failure = new Error('dashboard unavailable');
  const scrolled = [], rendered = [];
  const provider = { setAttribute() {}, scrollIntoView: options => scrolled.push(options.behavior) };
  const context = {
    data: { settings: {} }, drafts: new Map([['row', { selected: true }]]), preview: [{ conversationId: 'row' }],
    get: () => provider, perform: fn => fn(), preselectProvider() {}, hideResults() {}, notice() {},
    renderDashboard: refreshProvider => rendered.push([refreshProvider, context.preview, context.drafts.size]),
    call: async (name, args) => {
      if (name === 'app_get_dashboard') throw failure;
      return args.settings;
    },
  };
  runPanelSnippet(code, context);
  await assert.rejects(context.savePolicy({ target: { name: 'maxBytes', type: 'number', valueAsNumber: 37 } }), error => error === failure);
  assert.deepEqual(rendered, [[false, undefined, 0]]);
  assert.equal(context.data.settings.maxBytes, 37);

  const modeChange = { target: { name: 'mode', type: 'radio', value: 'background' } };
  await context.savePolicy(modeChange);
  context.matchMedia = query => {
    assert.equal(query, '(prefers-reduced-motion: reduce)');
    return { matches: true };
  };
  await context.savePolicy(modeChange);
  assert.deepEqual(scrolled, ['smooth', 'auto']);
});

function panelElement(attributes = {}) {
  return {
    attributes, dataset: {}, listeners: {}, children: [], textContent: '',
    getAttribute(name) { return this.attributes[name] ?? null; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    append(node) { this.children.push(node); },
    replaceChildren() { this.children = []; },
    insertRow() { const row = panelElement(); this.append(row); return row; },
    insertCell() { const cell = panelElement(); this.append(cell); return cell; },
  };
}

async function languagePanel(navigator, storage) {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const { code } = await transform([
    part('function utf8Bytes(', 'function providerInput('),
    part('const connectionReasons', 'function renderDashboard('),
    part('function matchesFilter(', 'function showResults('),
    part('function initLanguage(', "get('toggle-provider-advanced')?.addEventListener"),
    'initLanguage();',
  ].join('\n'), { loader: 'ts' });
  const template = await readFile(new URL('../ui/template.html', import.meta.url), 'utf8');
  const staticElements = [...template.matchAll(/<\w+\b([^>]*)>/g)].map(([, attributes]) =>
    panelElement(Object.fromEntries([...attributes.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]))));
  const nodes = Object.fromEntries(staticElements.filter(node => node.attributes.id).map(node => [node.attributes.id, node]));
  const providerDraft = staticElements.find(node => node.attributes.name === 'apiKey');
  const locale = staticElements.find(node => node.attributes.name === 'locale');
  const allElements = () => {
    const descendants = element => [element, ...element.children.flatMap(descendants)];
    return staticElements.flatMap(descendants);
  };
  const context = {
    TextEncoder, preview: undefined, drafts: new Map(), filter: { value: 'all' },
    data: { conversations: [], ls: { connected: false } },
    switches: { querySelector: selector => selector === '[name="locale"]' ? locale : { valueAsNumber: 80 } },
    rows: nodes.rows, get: id => nodes[id], updateControls() {},
    document: { documentElement: {}, querySelectorAll: allElements, createElement: () => panelElement() },
    window: { setInterval: () => 1 }, app: { getHostCapabilities: () => ({}) }, connectionTimer: undefined,
  };
  panelI18n(context, navigator, storage);
  runInNewContext(code, context);
  const copy = key => staticElements.find(node => node.getAttribute('data-i18n') === key).textContent;
  return { context, nodes, providerDraft, locale, copy };
}

test('a non-Chinese navigator.language renders the UI in English by default', async () => {
  const { context, nodes, copy } = await languagePanel({ language: 'en-US' });
  assert.equal(context.document.documentElement.lang, 'en');
  assert.equal(copy('policyTab'), 'Policy & Switches');
  assert.equal(copy('historyTab'), 'History Cleanup');
  assert.equal(copy('monitorTab'), 'Context & Usage');
  assert.equal(copy('connectionLoading'), 'Connecting…');
  assert.equal(nodes['ui-language-label'].textContent, '中文');
  assert.equal(nodes['preview-type-tag'].textContent, '🎨 Design｜');
});

test('a Chinese navigator.language renders the UI in Simplified Chinese by default', async () => {
  const blocked = { getItem() { throw new Error('storage blocked'); }, setItem() { throw new Error('storage blocked'); } };
  const { context, nodes, copy } = await languagePanel({ language: 'zh-CN' }, blocked);
  assert.equal(context.document.documentElement.lang, 'zh-CN');
  assert.equal(copy('policyTab'), '策略与开关');
  assert.equal(copy('historyTab'), '整理历史会话');
  assert.equal(copy('monitorTab'), '上下文与用量');
  assert.equal(copy('connectionLoading'), '正在连接');
  assert.equal(nodes['ui-language-label'].textContent, 'EN');
  assert.equal(nodes['preview-type-tag'].textContent, '🎨 设计｜');
  nodes['ui-language'].listeners.click();
  assert.equal(copy('historyTab'), 'History Cleanup');
  assert.equal(context.document.documentElement.lang, 'en');
});

test('switching UI language preserves unsaved provider settings, title locale, and selected history drafts', async () => {
  const stored = new Map();
  const storage = { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) };
  const { context, nodes, providerDraft, locale, copy } = await languagePanel(
    { languages: ['en-US', 'zh-CN'], language: 'zh-CN' }, storage,
  );
  assert.equal(copy('historyTab'), 'History Cleanup');
  providerDraft.value = 'unsaved-key';
  locale.value = 'en';
  const row = { conversationId: 'a', title: 'chat A', suggestedTitle: 'proposed title', source: 'llm' };
  context.preview = [row];
  context.renderRows();
  const [selection, names] = nodes.rows.children[0].children;
  const [check] = selection.children;
  const [, input] = names.children;
  input.value = 'my edited title';
  input.listeners.input();
  check.checked = true;
  check.listeners.change();
  context.document.activeElement = input;
  input.selectionStart = 5;
  nodes['tab-history'].setAttribute('aria-selected', 'true');
  const before = context.drafts.get('a');

  nodes['ui-language'].listeners.click();

  assert.equal(stored.get('agy-session-title.ui-lang'), 'zh');
  assert.equal(nodes['ui-language'].getAttribute('aria-label'), '切换为英文界面');
  assert.equal(copy('historyTab'), '整理历史会话');
  assert.equal(names.children[1], input);
  assert.equal(selection.children[0], check);
  assert.equal(input.getAttribute('placeholder'), '输入完整的规范标题');
  assert.equal(input.getAttribute('aria-label'), '拟改新名，chat A');
  assert.equal(context.document.activeElement, input);
  assert.equal(input.selectionStart, 5);
  assert.equal(input.value, 'my edited title');
  assert.equal(check.checked, true);
  assert.deepEqual({ ...context.drafts.get('a') }, { title: 'my edited title', selected: true });
  assert.equal(context.drafts.get('a'), before);
  assert.equal(providerDraft.value, 'unsaved-key');
  assert.equal(locale.value, 'en');
  assert.equal(nodes['preview-type-tag'].textContent, '🎨 Design｜');
  assert.equal(nodes['tab-history'].getAttribute('aria-selected'), 'true');
  const reopened = await languagePanel({ language: 'en-US' }, storage);
  assert.equal(reopened.copy('historyTab'), '整理历史会话');
  nodes['ui-language'].listeners.click();
  assert.equal(input.getAttribute('placeholder'), 'Enter a complete structured title');
  assert.equal(copy('historyTab'), 'History Cleanup');
});

test('switching language repaints each structured connection and local index diagnosis in place', async () => {
  const { context, nodes } = await languagePanel({ language: 'en-US' });
  for (const [code, status, enReason, zhReason, enIndex, zhIndex] of [
    ['LS_ENV_MISSING', 'missing', /does not have write credentials/, /尚未取得写入凭据/, /index is missing/, /找不到本地会话索引/],
    ['LS_BRIDGE_EXPIRED', 'permission_denied', /write connection has expired/, /桥接已过期/, /does not have permission/, /没有权限/],
    ['LS_AUTH_FAILED', 'incompatible', /rejected the write credentials/, /拒绝了当前/, /incompatible format/, /格式不兼容/],
    ['LS_AUTH_REJECTED', 'incompatible', /rejected the write credentials/, /拒绝了当前/, /incompatible format/, /格式不兼容/],
    ['LS_UNREACHABLE', 'unreadable', /Could not reach/, /无法连接/, /Could not read/, /无法读取/],
  ]) {
    context.data.ls = { connected: false, code, indexStatus: status, message: 'wrong language', indexError: 'wrong language' };
    context.renderConnection();
    context.renderRows();
    const cell = nodes.rows.children[0].children[0];
    assert.equal(nodes.connection.textContent, 'Preview only');
    assert.match(nodes['connection-reason'].textContent, enReason);
    assert.match(nodes['connection-repair'].textContent, /then click Recheck/);
    assert.match(nodes['index-diagnosis'].textContent, enIndex);
    assert.equal(cell.textContent, nodes['index-diagnosis'].textContent);

    nodes['ui-language'].listeners.click();
    assert.equal(nodes.connection.textContent, '仅预览');
    assert.match(nodes['connection-reason'].textContent, zhReason);
    assert.match(nodes['connection-repair'].textContent, /随后重新检测/);
    assert.match(nodes['index-diagnosis'].textContent, zhIndex);
    assert.equal(nodes.rows.children[0].children[0], cell);
    assert.equal(cell.textContent, nodes['index-diagnosis'].textContent);
    nodes['ui-language'].listeners.click();
  }
});

test('provider panel disclosure masks plaintext keys, moves trapped focus on collapse, and guards step 3 when disconnected', async () => {
  const source = await readFile(new URL('../ui/src/main.ts', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const snippet = [
    part('function updateControls(', 'async function perform('),
    part('function providerInput(', 'function renderModels('),
    part('let providerPanelExpanded =', 'async function start('),
  ].join('\n');
  const { code } = await transform(snippet, { loader: 'ts', format: 'cjs' });
  const stepItems = ['1', '2', '3'].map(index => ({
    dataset: { stepIndex: index }, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
  }));
  const stepStrip = { dataset: {}, querySelectorAll: () => stepItems };
  const previewClasses = new Set();
  const previewButton = { classList: { toggle: (name, on) => on ? previewClasses.add(name) : previewClasses.delete(name) } };
  const keyInput = { value: 'secret-key', type: 'text' };
  const toggleBtn = { attributes: {}, focused: false, setAttribute(k, v) { this.attributes[k] = v; }, focus() { this.focused = true; }, addEventListener(e, fn) { this.click = fn; } };
  const collapse = { inert: false, attributes: {}, contains: el => el === keyInput, setAttribute(k, v) { this.attributes[k] = v; } };
  const nodes = {
    provider: { dataset: {} },
    'toggle-provider-panel': toggleBtn,
    'toggle-provider-label': {},
    'provider-collapse': collapse,
    'toggle-key-visibility': { attributes: {}, setAttribute(k, v) { this.attributes[k] = v; } },
    'step-strip': stepStrip,
    preview: previewButton,
    'history-disabled': {},
    refresh: {},
    authorize: { setAttribute() {} },
    recheck: { setAttribute() {} },
    apply: {},
    'save-and-enable': { hidden: true, classList: { toggle() {} } },
  };
  const context = {
    document: { activeElement: keyInput },
    get: id => nodes[id],
    providerForm: { elements: { namedItem: name => name === 'apiKey' ? keyInput : { value: '' } }, querySelector: () => ({ classList: { toggle() {} } }) },
    busy: false, switches: {}, enabled: {}, providerFields: {}, options: {}, applyButton: {}, undoButton: { dataset: {} },
    previewUsesModel: {}, selectAll: {}, filter: { value: 'unformatted' }, rollbackArmed: false, armedBatchId: undefined,
    rows: { querySelectorAll: () => [] }, historyEnabled: () => true,
    data: { settings: { mode: 'background', enabled: true }, ls: { connected: false }, lastBatch: null },
    preview: [{ conversationId: 'a', title: 'old' }],
    selectedItems: () => [{ conversationId: 'a', title: 'new' }],
  };
  runPanelSnippet(code, context);
  // Disconnected with selected items stays on step 2 and keeps preview primary
  context.updateControls();
  assert.equal(stepStrip.dataset.step, '2');
  assert.equal(stepItems[1].attributes['aria-current'], 'step');
  assert.equal(previewClasses.has('is-secondary'), false);
  // Connected with selected items advances to step 3 and demotes preview
  context.data.ls.connected = true;
  context.updateControls();
  assert.equal(stepStrip.dataset.step, '3');
  assert.equal(stepItems[2].attributes['aria-current'], 'step');
  assert.equal(previewClasses.has('is-secondary'), true);
  // Expand then collapse masks plaintext key and moves focus back to toggle button
  context.setProviderExpanded(true, true);
  assert.equal(collapse.inert, false);
  keyInput.type = 'text';
  context.setProviderExpanded(false, true);
  assert.equal(collapse.inert, true);
  assert.equal(keyInput.type, 'password');
  assert.equal(keyInput.value, 'secret-key');
  assert.equal(toggleBtn.focused, true);
  // Subsequent sync does not fight user's manual collapse
  context.syncProviderDisclosure(true);
  assert.equal(collapse.inert, true);
});
