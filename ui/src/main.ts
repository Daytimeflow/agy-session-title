import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { version } from '../../package.json';
import { createTranslator, detectLanguage, persistLanguage, ToolError, type Copy, type Diagnostic } from './i18n';

type Row = {
  conversationId: string;
  title: string;
  firstUserMessage: string;
  formatted: boolean;
  locked: boolean;
  previousTitle?: string | null;
  suggestedTitle: string | null;
  source: 'llm' | 'heuristic';
  providerError?: string;
};
type Provider = { kind: string; baseUrl?: string; model?: string; effort?: string; apiKeyEnv?: string };
type ModelOption = { id: string; label: string };
type Vendor = { kind: string; id: string; label: string; baseUrl: string; apiKeyEnv: string; models: ModelOption[] };
type Catalog = { providers: Record<string, { installed?: boolean; supportsModel: boolean; models: ModelOption[]; efforts: ModelOption[] }>; vendors: Vendor[] };
type Settings = {
  enabled: boolean;
  dynamicHistoryRetitle: boolean;
  backgroundProvider: Provider | null;
  hasApiKey: boolean;
  [field: string]: boolean | string | number | Provider | null;
};
type Dashboard = {
  conversations: Row[];
  ls: {
    connected: boolean; code?: string; message?: string; repairCommand?: string;
    indexStatus?: 'ok' | 'missing' | 'permission_denied' | 'incompatible' | 'unreadable';
    indexError?: string;
  };
  settings: Settings;
  providerCatalog: Catalog;
  lastBatch: { id: string; count: number; createdAt: string } | null;
  worker: { code?: string; source?: string; message?: string } | null;
};
const { locale: uiLanguage, setLanguage, t, msg, setCopy, translate, errorText, hasMessage } = createTranslator(detectLanguage(navigator));

type Draft = { title: string; selected: boolean };
type ItemResult = { conversationId: string; updated?: boolean; restored?: boolean; title?: string; code?: string; message?: string };

const app = new App({ name: 'Session Title', version });
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const switches = get<HTMLFieldSetElement>('switches');
const options = get<HTMLFieldSetElement>('history-options');
const providerFields = get<HTMLFieldSetElement>('provider-fields');
const providerForm = get<HTMLFormElement>('provider-form');
const rows = get<HTMLTableSectionElement>('rows');
const filter = get<HTMLSelectElement>('filter');
const applyButton = get<HTMLButtonElement>('apply');
const undoButton = get<HTMLButtonElement>('undo');
const previewUsesModel = get<HTMLInputElement>('model-preview');
const selectAll = get<HTMLInputElement>('select-all');
const enabled = get<HTMLInputElement>('enabled');
const drafts = new Map<string, Draft>();
let data: Dashboard | undefined;
let preview: Row[] | undefined;
let busy = false;
let rollbackArmed = false;
let armedBatchId: string | undefined;
let modelChoiceTouched = false;
let connectionTimer: number | undefined;
let checkingConnection = false;

function setTheme(context: Partial<McpUiHostContext>) {
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
}
app.onhostcontextchanged = setTheme;

async function call<T>(name: string, args: Record<string, unknown> = {}, timeout = 90_000): Promise<T> {
  const result = await app.callServerTool({ name, arguments: args }, { timeout });
  const block = result.content?.find(item => item.type === 'text');
  const value = result.structuredContent ?? (block?.type === 'text' ? JSON.parse(block.text) : {});
  if (result.isError) throw new ToolError(value);
  return value as T;
}

function notice(copy?: Copy, error = false) {
  const feedback = get('feedback');
  setCopy(feedback, copy ?? (() => ''));
  feedback.hidden = !copy;
  feedback.dataset.error = String(error);
}

function historyEnabled() {
  return Boolean(data?.settings.enabled);
}

function selectedItems() {
  return (preview ?? []).flatMap(row => {
    const draft = drafts.get(row.conversationId);
    const title = draft?.title.trim();
    return draft?.selected && title && title !== row.title && !row.locked
      ? [{ conversationId: row.conversationId, title, expectedTitle: row.title }]
      : [];
  });
}

function updateControls() {
  switches.disabled = busy || !data;
  enabled.disabled = busy || !data;
  providerFields.disabled = busy || !data;
  options.disabled = busy || !data;
  get('history-disabled').hidden = !data || historyEnabled();
  get<HTMLButtonElement>('refresh').disabled = busy || !data;
  for (const id of ['authorize', 'recheck']) {
    get(id)?.setAttribute('aria-disabled', String(busy));
  }
  get<HTMLButtonElement>('apply').disabled = busy || !data?.ls.connected || !historyEnabled() || !selectedItems().length;
  setCopy(applyButton, msg('apply', { count: selectedItems().length }));
  undoButton.disabled = busy || !data?.ls.connected || !data?.lastBatch?.count;
  if (rollbackArmed && data?.lastBatch?.id !== armedBatchId) {
    rollbackArmed = false;
    armedBatchId = undefined;
  }
  setCopy(undoButton, msg(rollbackArmed ? 'confirmUndo' : 'undo'));
  const previewUnavailable = !historyEnabled() || filter.value === 'locked';
  get<HTMLButtonElement>('preview').disabled = busy || previewUnavailable;
  previewUsesModel.disabled = previewUnavailable || !data?.settings.backgroundProvider;
  rows.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
    button.disabled = busy || button.dataset.unavailable === 'true'
      || (button.dataset.requiresConnection === 'true' && !data?.ls.connected);
  });
  rows.querySelectorAll<HTMLInputElement>('input[type="text"], input[type="checkbox"]').forEach(input => {
    input.disabled = busy || input.dataset.unavailable === 'true';
  });
  const checks = Array.from(rows.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).filter(check => check.dataset.unavailable !== 'true');
  selectAll.disabled = busy || !checks.length;
  selectAll.checked = checks.length > 0 && checks.every(check => check.checked);
  selectAll.indeterminate = checks.some(check => check.checked) && !selectAll.checked;
  get('save-and-enable').hidden = data?.settings.mode !== 'zero-config' || !providerInput('kind').value;
}

async function perform(task: () => Promise<void>) {
  if (busy) return;
  const active = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null;
  const focusKey = active?.dataset?.focusKey || active?.id || '';
  busy = true;
  const region = typeof document !== 'undefined' ? document.querySelector('#policy:not([hidden]), #history:not([hidden])') : null;
  region?.setAttribute('aria-busy', 'true');
  notice();
  updateControls();
  try {
    await task();
  } catch (error) {
    notice(() => errorText(error instanceof ToolError ? error.details : undefined), true);
  } finally {
    busy = false;
    updateControls();
    region?.setAttribute('aria-busy', 'false');
    if (active && active !== document.body && (!document.activeElement || document.activeElement === document.body)) {
      restoreFocus(active, focusKey);
    }
  }
}

function restoreFocus(active: HTMLElement, focusKey: string) {
  const focusIfAvailable = (element: HTMLElement | null, options?: FocusOptions) => {
    if (!element?.isConnected || element === document.body || element.matches(':disabled') || !element.getClientRects().length) return false;
    if (document.defaultView?.getComputedStyle(element).visibility === 'hidden') return false;
    element.focus(options);
    return document.activeElement === element;
  };
  if (focusIfAvailable(active, { preventScroll: true })) return;
  if (focusKey) {
    const replacement = active.dataset?.focusKey
      ? document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"]`)
      : document.getElementById(focusKey);
    if (focusIfAvailable(replacement)) return;
  }
  if (active.dataset?.focusKey && Array.from(
    document.querySelectorAll<HTMLElement>('#rows .row-actions button:not(:disabled)'),
  ).some(button => focusIfAvailable(button))) return;
  if (focusIfAvailable(document.getElementById('filter'))) return;
  if (focusIfAvailable(document.getElementById('refresh'))) return;
  if (!focusIfAvailable(document.getElementById('history-heading'))) {
    focusIfAvailable(document.querySelector<HTMLElement>('[data-view][aria-selected="true"]'));
  }
}

function utf8Bytes(str: string) {
  return new TextEncoder().encode(str).length;
}

function truncateUtf8(str: string, maxBytes: number) {
  let fitted = '';
  let used = 0;
  for (const character of [...str]) {
    used += utf8Bytes(character);
    if (used > maxBytes) break;
    fitted += character;
  }
  return fitted;
}

function updateTitlePreview() {
  if (typeof document === 'undefined') return;
  const locale = switches.querySelector<HTMLSelectElement>('[name="locale"]')?.value;
  const enteredBudget = switches.querySelector<HTMLInputElement>('[name="maxBytes"]')?.valueAsNumber;
  const maxBytes = enteredBudget === undefined || !Number.isFinite(enteredBudget) ? 80
    : Math.min(80, Math.max(24, Math.floor(enteredBudget)));
  const sampleInEnglish = locale === 'en' || (locale !== 'zh' && uiLanguage() === 'en');
  const prefix = sampleInEnglish ? '🎨 Design｜' : '🎨 设计｜';
  const theme = sampleInEnglish ? 'Refactor session title workbench' : '重构会话命名工作台界面';
  const fittedTheme = truncateUtf8(theme, maxBytes - utf8Bytes(prefix)).trim();
  const tag = get('preview-type-tag');
  const sample = get('preview-sample-text');
  const limit = get('preview-byte-budget');
  if (tag) tag.textContent = prefix;
  if (sample) sample.textContent = fittedTheme;
  if (limit) limit.textContent = `${utf8Bytes(prefix + fittedTheme)} / ${maxBytes} B`;
}

function providerInput(name: string) {
  return providerForm.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement;
}
const apiKinds = ['openai-compatible', 'anthropic-messages', 'google-gemini'];
let providerAdvancedOpen = false;
let fetchedModels: { kind: string; endpoint: string; models: ModelOption[] } | undefined;

function normalizeEndpoint(value: string) {
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || /[?#]/.test(url.href)) return value.trim();
    return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages)$/, '').replace(/\/+$/, '');
  } catch {
    return value.trim();
  }
}
function providerVisibility() {
  const kind = providerInput('kind').value;
  const api = apiKinds.includes(kind);
  get('custom-model-field').hidden = !kind || providerInput('modelChoice').value !== '__custom__';
  get('refresh-models').hidden = kind !== 'agy-cli';
  for (const id of ['base-url', 'vendor-field', 'key-field', 'fetch-api-models', 'key-status']) get(id).hidden = !api;
  if (!api) providerAdvancedOpen = false;
  const advancedRow = get('provider-advanced-toggle-row');
  const advanced = get('advanced');
  if (advancedRow) advancedRow.hidden = !api;
  if (advanced) advanced.hidden = !api || !providerAdvancedOpen;
  get('toggle-provider-advanced')?.setAttribute?.('aria-expanded', String(providerAdvancedOpen));
  get('clear-key').hidden = !api || !data?.settings.hasApiKey;
}
function apiVendors() {
  return data?.providerCatalog.vendors.filter(vendor => vendor.kind === providerInput('kind').value) ?? [];
}
function vendorForEndpoint(baseUrl: string) {
  const vendors = apiVendors();
  const endpoint = normalizeEndpoint(baseUrl);
  return vendors.find(vendor => vendor.baseUrl && normalizeEndpoint(vendor.baseUrl) === endpoint)
    ?? vendors.find(vendor => !vendor.baseUrl);
}
function selectedVendor() {
  return apiVendors().find(vendor => vendor.id === providerInput('vendor').value);
}
function renderVendors(baseUrl?: string) {
  const select = providerInput('vendor');
  const vendors = apiVendors();
  select.replaceChildren(...vendors.map(vendor => translatedOption(vendor.id, `vendor.${vendor.id}`, vendor.label)));
  select.value = (baseUrl === undefined ? vendors[0] : vendorForEndpoint(baseUrl))?.id ?? '';
}
function applyVendor() {
  const vendor = selectedVendor();
  providerInput('baseUrl').value = vendor?.baseUrl ?? '';
  providerInput('apiKeyEnv').value = vendor?.apiKeyEnv ?? '';
}
function setKeyVisibility(visible: boolean) {
  (providerInput('apiKey') as HTMLInputElement).type = visible ? 'text' : 'password';
  const button = get('toggle-key-visibility');
  const label = button.querySelector?.('.btn-label') ?? button;
  setCopy(label, msg(visible ? 'hide' : 'show'));
  setCopy(button, msg(visible ? 'showKeyValue' : 'showKey'), 'aria-label');
}
function resetDraftKey() {
  providerInput('apiKey').value = '';
  setKeyVisibility(false);
}
function translatedOption(id: string, key: string, label = id) {
  const option = new Option(label, id);
  if (hasMessage(key)) setCopy(option, msg(key));
  return option;
}
function renderModels(value?: string) {
  const kind = providerInput('kind').value;
  let models = apiKinds.includes(kind) ? selectedVendor()?.models ?? [] : data?.providerCatalog.providers[kind]?.models ?? [];
  if (fetchedModels?.kind === kind && fetchedModels.endpoint === normalizeEndpoint(providerInput('baseUrl').value)) {
    const combined = new Map(models.map(item => [item.id, item]));
    const sorted = [...fetchedModels.models].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
    for (const item of sorted) if (item.id !== '__custom__' && !combined.has(item.id)) combined.set(item.id, item);
    models = [...combined.values()];
  }
  const select = providerInput('modelChoice') as HTMLSelectElement;
  select.disabled = !kind;
  if (select.disabled) {
    select.replaceChildren(translatedOption('', 'chooseKind'));
    providerInput('model').value = '';
    providerVisibility();
    return;
  }
  select.replaceChildren(...models.map(item => item.id ? new Option(item.label, item.id) : translatedOption('', `model.${kind}`, item.label)),
    translatedOption('__custom__', 'customModelOption'));
  const found = value !== undefined && models.some(item => item.id === value);
  const recommended = models[0]?.id;
  select.value = found ? value : value !== undefined || !models.length ? '__custom__' : recommended ?? '__custom__';
  providerInput('model').value = found || value === undefined ? '' : value;
  providerVisibility();
}
function renderEfforts(value?: string) {
  const kind = providerInput('kind').value;
  const select = providerInput('effort') as HTMLSelectElement;
  const efforts = data?.providerCatalog.providers[kind]?.efforts ?? [];
  select.disabled = !kind;
  const keyForEffort = (id: string) => {
    if (!id) return apiKinds.includes(kind) ? 'effortApiDefault' : 'effortDefault';
    if (id === 'off') return kind === 'dsh-cli' ? 'effortDshOff' : 'effortApiOff';
    if (id === 'low' && (kind === 'agy-cli' || kind === 'codex-cli')) return 'effortCliLow';
    return `effort.${id}`;
  };
  select.replaceChildren(...efforts.map(item => translatedOption(item.id, keyForEffort(item.id), item.label)));
  if (!kind) { select.add(translatedOption('', 'chooseKind')); return; }
  if (value !== undefined && !efforts.some(item => item.id === value)) select.add(new Option(value, value));
  select.value = value ?? '';
}
function preselectProvider() {
  if (!data || providerInput('kind').value) return false;
  const providers = data.providerCatalog.providers;
  const kind = ['agy-cli', 'codex-cli', 'dsh-cli'].find(kind => providers[kind]?.installed) ?? 'openai-compatible';
  providerInput('kind').value = kind;
  renderVendors();
  applyVendor();
  renderModels();
  renderEfforts();
  return true;
}
function readProvider(): Provider | null {
  const kind = providerInput('kind').value;
  if (!kind) return null;
  const model = providerInput('modelChoice').value === '__custom__' ? providerInput('model').value.trim() : providerInput('modelChoice').value;
  return { kind, model, effort: providerInput('effort').value, ...(apiKinds.includes(kind) && {
    baseUrl: providerInput('baseUrl').value.trim(), apiKeyEnv: providerInput('apiKeyEnv').value.trim(),
  }) };
}
function updateProviderSummary() {
  if (!data) return;
  const provider = data.settings.backgroundProvider;
  setCopy(get('provider-summary'), provider ? () => t('currentProvider', {
    provider: hasMessage(provider.kind) ? t(provider.kind) : provider.kind,
    model: provider.model || t('defaultModel'),
    effort: provider.effort ? ` · ${hasMessage(`effort.${provider.effort}`) ? t(`effort.${provider.effort}`) : provider.effort === 'off' ? t(provider.kind === 'dsh-cli' ? 'effortDshOff' : 'effortApiOff') : provider.effort}` : '',
  }) : msg('providerUnset'));
  get('provider').classList.toggle('active', data.settings.mode === 'background');
}

function renderSettings(refreshProvider: boolean) {
  if (!data) return;
  enabled.checked = data.settings.enabled;
  switches.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]').forEach(input => {
    const value = data!.settings[input.name];
    if (input instanceof HTMLInputElement && input.type === 'radio') input.checked = input.value === value;
    else if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = Boolean(value);
    else input.value = String(value);
  });
  if (refreshProvider) {
    const provider = data.settings.backgroundProvider;
    for (const kind of ['agy-cli', 'codex-cli', 'dsh-cli'] as const) {
      const option = (providerInput('kind') as HTMLSelectElement).querySelector<HTMLOptionElement>(`option[value="${kind}"]`);
      if (option) setCopy(option, () => t(data?.providerCatalog.providers[kind]?.installed ? 'cliInstalled' : 'cliMissing', { name: t(kind) }));
    }
    providerInput('kind').value = provider?.kind ?? '';
    renderVendors(provider?.baseUrl ?? '');
    for (const field of ['baseUrl', 'apiKeyEnv'] as const) providerInput(field).value = provider?.[field] ?? '';
    resetDraftKey();
    renderModels(provider ? provider.model ?? '' : undefined);
    renderEfforts(provider ? provider.effort ?? '' : undefined);
    if (data.settings.mode === 'background') preselectProvider();
  }
  setCopy(get('key-status'), msg(data.settings.hasApiKey ? 'keyAvailable' : 'keyNeeded'));
  get('clear-key').hidden = !apiKinds.includes(providerInput('kind').value) || !data.settings.hasApiKey;
  if (!modelChoiceTouched) previewUsesModel.checked = Boolean(data.settings.backgroundProvider);
  if (!data.settings.backgroundProvider) previewUsesModel.checked = false;
  updateProviderSummary();
  if (typeof updateTitlePreview === 'function') updateTitlePreview();
}

const connectionReasons = new Set(['LS_ENV_MISSING', 'LS_BRIDGE_EXPIRED', 'LS_AUTH_FAILED',
  'LS_AUTH_REJECTED', 'LS_UNREACHABLE', 'LS_ADDRESS_INVALID', 'LS_HTTP_ERROR', 'LS_RESPONSE_INVALID']);

function indexDiagnosis(ls?: Dashboard['ls']) {
  const status = ls?.indexStatus;
  return status && status !== 'ok' ? t(status) : '';
}

async function checkWriteConnection() {
  if (!data || data.ls.connected || document.hidden || busy || checkingConnection) return;
  const current = data;
  const previous = data.ls;
  checkingConnection = true;
  try {
    const ls = await call<Dashboard['ls']>('app_get_connection_status', {}, 6_000);
    if (data !== current || data.ls !== previous || busy || document.hidden) return;
    if (!ls.connected) {
      data.ls = { ...ls, indexStatus: previous.indexStatus, indexError: previous.indexError };
      if (ls.code !== previous.code) renderConnection();
      return;
    }
    if (previous.indexStatus && !preview?.length) {
      const fresh = await call<Dashboard>('app_get_dashboard');
      if (data !== current || busy || data.ls.connected || document.hidden) return;
      data = fresh;
      reconcilePreview(data.conversations);
      renderDashboard(false);
      if (!data.ls.connected) return;
    } else {
      data.ls = ls;
      renderConnection();
    }
    updateControls();
    notice(msg('autoReconnected'));
  } catch { /* A transient host failure can be rechecked on the next tick. */ }
  finally { checkingConnection = false; }
}

function renderConnection() {
  if (!data) return;
  const { connected } = data.ls;
  const connection = get('connection');
  setCopy(connection, msg(connected ? 'connected' : 'previewOnly'));
  connection.dataset.tone = connected ? 'good' : '';
  const detail = get('connection-detail');
  const active = document.activeElement as HTMLElement | null;
  const focusWasInBanner = connected && active && detail.contains(active);
  detail.hidden = connected;
  if (focusWasInBanner) restoreFocus(active, '');
  if (connected) {
    if (connectionTimer !== undefined) window.clearInterval(connectionTimer);
    connectionTimer = undefined;
  } else {
    const code = data.ls.code ?? '';
    const canMessage = Boolean(app.getHostCapabilities()?.message);
    const reason = get('connection-reason');
    const repair = get('connection-repair');
    const index = get('index-diagnosis');
    setCopy(reason, () => errorText({ code: connectionReasons.has(code) ? code : undefined }, 'writeUnavailable'));
    const prepare = code === 'LS_UNREACHABLE' ? msg('repairUnreachable')
      : code === 'LS_ADDRESS_INVALID' ? msg('repairAddress')
      : code === 'LS_AUTH_FAILED' || code === 'LS_AUTH_REJECTED' ? msg('repairAuth') : undefined;
    setCopy(repair, () => [
      prepare?.(), t(canMessage ? 'repairInPanel' : 'repairInConversation'),
    ].filter(Boolean).join(t('sentenceGap')));
    setCopy(index, () => indexDiagnosis(data?.ls));
    index.hidden = !index.textContent;
    get('authorize').hidden = !canMessage;
    connectionTimer ??= window.setInterval(checkWriteConnection, 3_000);
  }
}

function renderDashboard(refreshProvider = true) {
  if (!data) return;
  renderConnection();
  const count = data.conversations.length;
  setCopy(get('history-count'), msg('pendingCount', { count: data.conversations.filter(row => !row.formatted && !row.locked).length }));
  setCopy(get('history-meta'), () => indexDiagnosis(data?.ls) ? t('snapshotUnavailable')
    : t(data?.ls.connected ? 'recentCount' : 'recentSnapshotCount', { count }));
  const batch = data.lastBatch;
  setCopy(get('batch'), batch ? () => t('lastBatch', {
    count: batch.count, date: new Date(batch.createdAt).toLocaleString(uiLanguage()),
  }) : msg('noBatch'));
  renderSettings(refreshProvider);
  renderRows();
}

function matchesFilter(row: Row) {
  return filter.value === 'locked' ? row.locked : filter.value === 'all' ? !row.locked : !row.formatted && !row.locked;
}

function renderRows() {
  const source = (preview ?? data?.conversations ?? []).filter(matchesFilter);
  rows.replaceChildren();
  if (!source.length) {
    const empty = rows.insertRow().insertCell();
    empty.colSpan = 4;
    setCopy(empty, () => indexDiagnosis(data?.ls) || t('historyEmpty'));
  }
  for (const row of source) {
    const tr = rows.insertRow();
    const selection = tr.insertCell();
    const old = tr.insertCell();
    const original = document.createElement('span');
    original.className = 'row-title';
    const title = () => row.title || t('untitled');
    setCopy(original, title);
    original.title = row.conversationId;
    old.append(original);
    if (row.firstUserMessage) {
      const message = document.createElement('small');
      message.className = 'muted';
      message.textContent = row.firstUserMessage;
      old.append(message);
    }

    const draft = drafts.get(row.conversationId) ?? { title: row.suggestedTitle ?? '', selected: false };
    if (preview && !row.locked) drafts.set(row.conversationId, draft);
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 4000;
    input.value = draft.title;
    setCopy(input, msg(preview ? 'titlePlaceholder' : 'generateToEdit'), 'placeholder');
    setCopy(input, () => t('proposedFor', { title: title() }), 'aria-label');
    input.readOnly = !preview || row.locked;
    input.dataset.focusKey = `input:${row.conversationId}`;
    old.append(input);

    const status = tr.insertCell();
    const badge = document.createElement('span');
    badge.className = 'status';
    badge.dataset.tone = row.locked ? 'danger' : row.formatted ? 'good' : 'info';
    setCopy(badge, msg(row.locked ? 'locked' : row.formatted ? 'formatted' : 'needsFormatting'));
    status.append(badge);
    if (row.suggestedTitle || row.providerError) {
      const origin = document.createElement('small');
      origin.className = 'muted';
      setCopy(origin, msg(row.providerError ? 'modelFallback' : row.source === 'llm' ? 'modelSuggestion' : 'ruleSuggestion'));
      if (row.providerError) setCopy(origin, () => errorText({ code: row.providerError }, 'PROVIDER_FAILED'), 'title');
      status.append(origin);
    }

    const lock = document.createElement('button');
    lock.type = 'button';
    const lockAction = msg(row.locked ? 'unlock' : 'lock');
    setCopy(lock, lockAction);
    setCopy(lock, () => t('rowAction', { action: lockAction(), title: title() }), 'aria-label');
    lock.dataset.focusKey = `lock:${row.conversationId}`;
    lock.dataset.requiresConnection = String(row.locked);
    lock.addEventListener('click', () => perform(async () => {
      hideResults();
      await call('app_toggle_lock', { conversationId: row.conversationId, locked: !row.locked });
      data = await call<Dashboard>('app_get_dashboard');
      reconcilePreview(data.conversations);
      renderDashboard(false);
      notice(msg(row.locked ? 'unlockedNotice' : 'lockedNotice'));
    }));
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    actions.append(lock);
    if (row.previousTitle != null) {
      const restore = document.createElement('button');
      restore.type = 'button';
      setCopy(restore, msg('restore'));
      setCopy(restore, () => t('restoreTo', { title: row.previousTitle || t('untitled') }), 'title');
      setCopy(restore, () => t('rowAction', { action: t('restore'), title: title() }), 'aria-label');
      restore.dataset.focusKey = `restore:${row.conversationId}`;
      restore.dataset.unavailable = String(row.locked);
      restore.dataset.requiresConnection = 'true';
      restore.addEventListener('click', () => perform(async () => {
        hideResults();
        const restored = await call<{ title: string }>('app_restore_previous_title', {
          conversationId: row.conversationId, expectedTitle: row.title,
        });
        drafts.delete(row.conversationId);
        if (preview) preview = preview.filter(item => item.conversationId !== row.conversationId);
        data = await call<Dashboard>('app_get_dashboard');
        reconcilePreview(data.conversations);
        renderDashboard(false);
        notice(() => t('restoredTitle', { title: restored.title || t('untitled') }));
      }));
      actions.append(restore);
    }
    tr.insertCell().append(actions);

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.dataset.focusKey = `check:${row.conversationId}`;
    check.checked = draft.selected;
    setCopy(check, () => t('selectConversation', { title: title() }), 'aria-label');
    const updateRow = () => {
      const unavailable = !preview || row.locked || !draft.title.trim() || draft.title.trim() === row.title;
      check.dataset.unavailable = String(unavailable);
      if (unavailable) draft.selected = check.checked = false;
    };
    updateRow();
    input.addEventListener('input', () => {
      draft.title = input.value;
      updateRow();
      updateControls();
    });
    check.addEventListener('change', () => {
      draft.selected = check.checked;
      updateControls();
    });
    selection.append(check);
  }
  updateControls();
}

function showResults(results: ItemResult[], kind: 'updated' | 'restored') {
  const list = get('item-results');
  list.replaceChildren();
  for (const result of results) {
    const entry = document.createElement('li');
    const title = data?.conversations.find(row => row.conversationId === result.conversationId)?.title;
    setCopy(entry, () => {
      const status = result[kind] ? t(kind) : result.code ? errorText(result) : t('unchanged');
      return `${result.title || title || result.conversationId} · ${status}`;
    });
    list.append(entry);
  }
  list.hidden = !results.length;
  notice(() => t('batchResult', { action: t(kind), count: results.filter(result => result[kind]).length, total: results.length }),
    results.some(result => Boolean(result.code)));
}

function resetPreview() {
  preview = undefined;
  drafts.clear();
}

const savePolicy = (event: Event) => perform(async () => {
  if (!data) return;
  hideResults();
  const input = event.target as HTMLInputElement;
  const value = input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.valueAsNumber : input.value;
  const needsProvider = input.name === 'mode' && value === 'background' && !data.settings.backgroundProvider;
  try {
    data.settings = await call<Settings>('app_update_settings', { settings: { [input.name]: value } });
  } catch (error) {
    renderSettings(false);
    throw error;
  }
  if (needsProvider) preselectProvider();
  if (['enabled', 'dynamicHistoryRetitle', 'locale', 'maxBytes'].includes(input.name)) {
    resetPreview();
    try {
      data = await call<Dashboard>('app_get_dashboard');
    } finally {
      renderDashboard(false);
    }
  } else {
    renderDashboard(false);
  }
  if (needsProvider) {
    notice(msg('modelPreselected'));
    const provider = get('provider');
    const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    provider.setAttribute('tabindex', '-1');
    provider.focus?.({ preventScroll: true });
    provider.scrollIntoView?.({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'nearest' });
  } else {
    notice(msg('settingsSaved'));
  }
});
switches.addEventListener('change', savePolicy);
switches.addEventListener('input', event => {
  const { name } = event.target as HTMLInputElement | HTMLSelectElement;
  if (name === 'locale' || name === 'maxBytes') updateTitlePreview();
});
enabled.addEventListener('change', savePolicy);
previewUsesModel.addEventListener('change', () => { modelChoiceTouched = true; });
selectAll.addEventListener('change', () => {
  const checked = selectAll.checked;
  rows.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not(:disabled)').forEach(check => {
    check.checked = checked;
    check.dispatchEvent(new Event('change'));
  });
  updateControls();
});

providerInput('kind').addEventListener('change', () => {
  resetDraftKey();
  fetchedModels = undefined;
  renderVendors();
  applyVendor();
  renderModels();
  renderEfforts();
  updateControls();
});
providerInput('vendor').addEventListener('change', () => {
  resetDraftKey();
  fetchedModels = undefined;
  applyVendor();
  renderModels();
  renderEfforts();
});
providerInput('baseUrl').addEventListener('input', () => {
  resetDraftKey();
  const baseUrl = providerInput('baseUrl').value;
  const current = selectedVendor();
  const next = vendorForEndpoint(baseUrl);
  const changedVendor = current?.id !== next?.id;
  const staleModels = fetchedModels && fetchedModels.endpoint !== normalizeEndpoint(baseUrl);
  if (staleModels) fetchedModels = undefined;
  if (changedVendor || staleModels) {
    const model = readProvider()?.model;
    providerInput('vendor').value = next?.id ?? '';
    renderModels(model);
  }
  if (changedVendor || !next?.baseUrl) providerInput('apiKeyEnv').value = next?.apiKeyEnv ?? '';
});
providerForm.addEventListener('input', () => { get('test-result').hidden = true; });
providerForm.addEventListener('change', () => { get('test-result').hidden = true; });
providerInput('modelChoice').addEventListener('change', providerVisibility);
get('refresh-models').addEventListener('click', () => perform(async () => {
  if (!data) return;
  const choice = providerInput('modelChoice').value;
  const value = choice === '__custom__' ? providerInput('model').value : choice;
  const response = await call<{ providerCatalog: Catalog }>('app_refresh_models');
  data.providerCatalog = response.providerCatalog;
  renderModels(value);
  notice(msg('modelsRefreshed'));
}));
get('toggle-key-visibility').addEventListener('click', () => {
  setKeyVisibility((providerInput('apiKey') as HTMLInputElement).type === 'password');
});
get('fetch-api-models').addEventListener('click', () => perform(async () => {
  const provider = readProvider();
  if (!provider || !apiKinds.includes(provider.kind)) return;
  const result = get('test-result');
  result.hidden = false;
  result.dataset.error = 'false';
  setCopy(result, msg('fetchingModels'));
  try {
    const key = providerInput('apiKey').value;
    const response = await call<{ ok: boolean; models?: ModelOption[] } & Diagnostic>('app_fetch_provider_models', {
      provider, ...(key && { apiKey: key }),
    });
    if (!response.ok) {
      result.dataset.error = 'true';
      setCopy(result, () => errorText(response, 'fetchFailed'));
      return;
    }
    const models = response.models ?? [];
    fetchedModels = { kind: provider.kind, endpoint: normalizeEndpoint(provider.baseUrl ?? ''), models };
    renderModels(readProvider()?.model || models[0]?.id || '');
    setCopy(result, msg('fetchedModels', { count: models.length }));
  } catch {
    result.dataset.error = 'true';
    setCopy(result, msg('fetchFailed'));
  }
}));
get('clear-key').addEventListener('click', () => perform(async () => {
  if (!data) return;
  data.settings = await call<Settings>('app_update_settings', { settings: {}, apiKey: '' });
  resetDraftKey();
  renderSettings(false);
  notice(msg('keyCleared'));
}));
get('test-provider').addEventListener('click', () => perform(async () => {
  const result = get('test-result');
  result.hidden = false;
  setCopy(result, msg('testingModel'));
  result.dataset.error = 'false';
  const provider = readProvider();
  if (!provider) { setCopy(result, msg('chooseProvider')); result.dataset.error = 'true'; return; }
  try {
    const key = providerInput('apiKey').value;
    const response = await call<{ ok: boolean; title?: string; durationMs: number } & Diagnostic>('app_test_provider', {
      provider, sampleMessage: t('modelTestSample'), ...(key && { apiKey: key }),
    });
    result.dataset.error = String(!response.ok);
    setCopy(result, response.ok ? msg('testSuccessful', { duration: response.durationMs, title: response.title ?? '' })
      : () => t('testFailureReason', { duration: response.durationMs, reason: errorText(response, 'testFailed') }));
  } catch (error) {
    result.dataset.error = 'true';
    setCopy(result, () => errorText(error instanceof ToolError ? error.details : undefined, 'testFailed'));
  }
}));
async function saveProvider(enableBackground = false) {
    if (!data) return;
    const backgroundProvider = readProvider();
    if (enableBackground && !backgroundProvider) throw new ToolError({ diagnostic: 'chooseProvider' });
    const key = providerInput('apiKey').value;
    data.settings = await call<Settings>('app_update_settings', { settings: { backgroundProvider, ...(enableBackground && { mode: 'background' }) }, ...(key && { apiKey: key }) });
    if (!backgroundProvider) previewUsesModel.checked = false;
    renderSettings(true);
    notice(msg(enableBackground ? 'providerEnabled' : 'providerSaved'));
}
providerForm.addEventListener('submit', event => {
  event.preventDefault();
  void perform(() => saveProvider());
});
get('save-and-enable').addEventListener('click', () => perform(() => saveProvider(true)));

get('refresh').addEventListener('click', () => perform(async () => {
  hideResults();
  data = await call<Dashboard>('app_get_dashboard');
  reconcilePreview(data.conversations);
  renderDashboard();
}));
get('recheck').addEventListener('click', () => perform(async () => {
  hideResults();
  data = await call<Dashboard>('app_get_dashboard');
  reconcilePreview(data.conversations);
  renderDashboard(false);
  notice(msg(data.ls.connected ? 'recheckConnected' : 'recheckDisconnected'));
}));
function hideResults() {
  const list = get('item-results');
  if (!list) return;
  list.hidden = true;
  list.replaceChildren?.();
}
function reconcilePreview(conversations: Row[]) {
  rollbackArmed = false;
  armedBatchId = undefined;
  if (!preview) { drafts.clear(); return; }
  const fresh = new Map(conversations.map(row => [row.conversationId, row]));
  const kept: Row[] = [];
  for (const oldRow of preview) {
    const current = fresh.get(oldRow.conversationId);
    if (!current || current.locked || current.title !== oldRow.title) {
      drafts.delete(oldRow.conversationId);
      continue;
    }
    kept.push({ ...oldRow, ...current, suggestedTitle: oldRow.suggestedTitle, source: oldRow.source, providerError: oldRow.providerError });
  }
  if (kept.length) {
    preview = kept;
  } else {
    preview = undefined;
    drafts.clear();
  }
}
get('authorize').addEventListener('click', () => perform(async () => {
  const command = data?.ls.repairCommand ?? 'node "<pluginRoot>/bin/agy-title-cli.mjs" --cache-ls';
  const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: t('authorizePrompt', { command }) }] });
  if (result.isError) throw new ToolError({ diagnostic: 'authorizeFailed' });
  notice(msg('authorizeRequested'));
}));
filter.addEventListener('change', () => {
  hideResults();
  resetPreview();
  renderRows();
});
get('preview').addEventListener('click', () => perform(async () => {
  if (typeof hideResults === 'function') hideResults();
  resetPreview();
  preview = [];
  const useModel = previewUsesModel.checked;
  const byId = new Map<string, Row>();
  let candidateIds: string[] | undefined;
  let offset = 0;
  const pageSize = 8;
  let failures = 0;
  if (useModel) notice(msg('generating'));
  try {
    do {
      const response = await call<{ items: Row[]; candidateIds?: string[]; ls: Dashboard['ls']; modelFailureCount?: number }>(
        'app_preview_history', candidateIds
          ? { useModel, conversationIds: candidateIds.slice(offset, offset + pageSize) }
          : { filter: filter.value, useModel, offset: 0, limit: useModel ? pageSize : 50 },
      );
      candidateIds ??= response.candidateIds;
      for (const row of response.items) {
        if (!matchesFilter(row)) continue;
        const title = row.suggestedTitle ?? '';
        drafts.set(row.conversationId, { title, selected: !row.locked && Boolean(title.trim()) && title.trim() !== row.title });
        byId.set(row.conversationId, row);
      }
      preview = [...byId.values()];
      failures += response.modelFailureCount ?? 0;
      if (data) data.ls = response.ls;
      renderDashboard(false);
      if (useModel) notice(msg('generationProgress', { done: preview.length, total: candidateIds?.length ?? preview.length }));
      offset += pageSize;
    } while (useModel && candidateIds && offset < candidateIds.length);
  } catch (error) {
    resetPreview();
    renderDashboard(false);
    throw error;
  }
  const summary = msg('generationSummary', { count: preview.length, selected: selectedItems().length });
  notice(() => summary() + t('sentenceGap') + (useModel ? t('generationFailures', { count: failures }) : t('generationLocal')));
}));
applyButton.addEventListener('click', () => perform(async () => {
  hideResults();
  rollbackArmed = false;
  armedBatchId = undefined;
  const { results } = await call<{ results: ItemResult[] }>('app_apply_retitles', { items: selectedItems() });
  resetPreview();
  showResults(results, 'updated');
  await refreshAfterBatch();
}));
undoButton.addEventListener('click', () => {
  const batchId = data?.lastBatch?.id;
  if (busy || !batchId) return;
  if (!rollbackArmed || armedBatchId !== batchId) {
    rollbackArmed = true;
    armedBatchId = batchId;
    updateControls();
    notice(msg('undoPrompt'));
    return;
  }
  return perform(async () => {
    hideResults();
    rollbackArmed = false;
    armedBatchId = undefined;
    const { results } = await call<{ results: ItemResult[] }>('app_rollback_batch');
    resetPreview();
    showResults(results, 'restored');
    await refreshAfterBatch();
  });
});

async function refreshAfterBatch() {
  try {
    data = await call<Dashboard>('app_get_dashboard');
  } catch (error) {
    renderDashboard(false);
    notice(() => t('batchRefreshFailed', { reason: errorText(error instanceof ToolError ? error.details : undefined) }), true);
    return;
  }
  renderDashboard(false);
}

function initTabs() {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view]'));
  const views = tabs[0]?.closest?.<HTMLElement>('.views');
  let current: HTMLButtonElement | undefined;
  const syncIndicator = () => {
    if (!views || !current) return;
    views.style.setProperty('--tab-x', `${current.offsetLeft}px`);
    views.style.setProperty('--tab-w', `${current.offsetWidth}px`);
    views.dataset.tabIndicator = 'ready';
  };
  const activate = (active: HTMLButtonElement) => {
    for (const tab of tabs) {
      const selected = tab === active;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (tab.hasAttribute('aria-pressed')) tab.setAttribute('aria-pressed', String(selected));
      const panel = get(tab.dataset.view ?? '');
      if (panel) {
        panel.hidden = !selected;
        if (selected) panel.setAttribute('tabindex', '0');
        else panel.removeAttribute('tabindex');
      }
    }
    current = active;
    syncIndicator();
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activate(tab));
    tab.addEventListener('keydown', event => {
      let next: HTMLButtonElement;
      switch (event.key) {
        case 'ArrowLeft': next = tabs[(index - 1 + tabs.length) % tabs.length]; break;
        case 'ArrowRight': next = tabs[(index + 1) % tabs.length]; break;
        case 'Home': next = tabs[0]; break;
        case 'End': next = tabs[tabs.length - 1]; break;
        default: return;
      }
      event.preventDefault();
      activate(next);
      next.focus();
    });
  });
  const initial = tabs.find(tab => tab.getAttribute('aria-selected') === 'true' || tab.getAttribute('aria-pressed') === 'true') ?? tabs[0];
  if (initial) activate(initial);
  if (views && typeof window !== 'undefined') {
    window.addEventListener('resize', syncIndicator);
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(syncIndicator);
      observer.observe(views);
      tabs.forEach(tab => observer.observe(tab));
    }
  }
}
function initLanguage() {
  const render = () => {
    translate(document);
    get('ui-language-label').lang = uiLanguage() === 'zh' ? 'en' : 'zh-CN';
    updateTitlePreview();
  };
  get('ui-language').addEventListener('click', () => {
    const next = uiLanguage() === 'zh' ? 'en' : 'zh';
    setLanguage(next);
    persistLanguage(next);
    render();
  });
  render();
}

get('toggle-provider-advanced')?.addEventListener?.('click', () => {
  providerAdvancedOpen = !providerAdvancedOpen;
  providerVisibility();
});

initLanguage();
initTabs();

async function start() {
  try {
    await app.connect();
    setTheme(app.getHostContext() ?? {});
    data = await call<Dashboard>('app_get_dashboard');
    renderDashboard();
  } catch (error) {
    setCopy(get('connection'), msg('startupFailed'));
    notice(() => errorText(error instanceof ToolError ? error.details : undefined, 'hostUnavailable'), true);
  }
}

window.addEventListener('focus', checkWriteConnection);
document.addEventListener('visibilitychange', checkWriteConnection);
void start();
