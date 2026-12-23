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
  monitorEnabled?: boolean;
  backgroundProvider: Provider | null;
  hasApiKey: boolean;
  [field: string]: boolean | string | number | Provider | null | undefined;
};
type QuotaBucket = {
  id: string; name: string; window: string; remainingFraction: number; usedFraction: number;
  resetTime: string | null; resetInMs: number | null; expectedRemaining: number | null;
  paceDelta: number | null; paceTone: 'ahead' | 'on_pace' | 'fast_burn' | 'unknown';
};
type QuotaGroup = { name: string; description: string; buckets: QuotaBucket[] };
type TimelinePoint = {
  step: number; ts: string; contextTokens: number; freshInputTokens: number;
  cacheReadTokens: number; outputTokens: number; cacheHitRate: number;
  tps: number | null; durationSec: number | null; model: string;
};
type ActiveSessionMetrics = {
  conversationId: string; title: string; model: string; updatedAt: string;
  currentContextTokens: number; contextWindowTokens: number; contextPercent: number;
  health: 'fresh' | 'warm' | 'heavy' | 'critical';
  freshInputTokens: number; cacheReadTokens: number; outputTokens: number;
  sessionTotalTokens: number; sessionCostUsd?: number; sessionCacheHitRate: number; latestCacheHitRate: number;
  requests: number; toolCalls: number; errorCount: number;
  latestTps: number | null; avgTps: number | null; peakTps: number | null; tpsSamples: number;
  timeline: TimelinePoint[];
};
type ModelUsage = {
  model: string; displayName: string; requests: number; totalTokens: number;
  freshInputTokens: number; cacheReadTokens: number; outputTokens: number;
  estimatedCostUsd?: number; cacheHitRate: number; avgTps: number | null; share: number;
};
type ActivityBucket = {
  key: string; label: string; startMs?: number; endMs?: number; requests: number; totalTokens: number;
  cacheReadTokens: number; freshInputTokens: number; outputTokens: number; estimatedCostUsd?: number;
};
type TopSession = {
  conversationId: string; title: string; model: string; peakContextTokens: number;
  currentContextTokens: number; contextWindowTokens: number; contextPercent: number;
  health: 'fresh' | 'warm' | 'heavy' | 'critical';
  cacheHitRate: number; avgTps: number | null; latestTps: number | null;
  requests: number; totalTokens: number; estimatedCostUsd?: number; updatedAt: string;
};
type TelemetryData = {
  enabled: boolean;
  generatedAt: string;
  window: '24h' | '7d' | '30d';
  quota?: { status: 'ok' | 'unavailable'; fetchedAt: string | null; groups: QuotaGroup[] };
  summary?: {
    totalRequests: number; totalSessions: number; totalTokens: number;
    freshInputTokens: number; cacheReadTokens: number; outputTokens: number;
    estimatedCostUsd?: number; freshInputCostUsd?: number; cacheReadCostUsd?: number;
    outputCostUsd?: number; cacheSavedUsd?: number;
    cacheHitRate: number; toolCalls: number; errorCount: number; errorRate: number;
    avgTps: number | null; peakTps: number | null; tpsSamples: number; skippedSessions?: number;
  };
  activeSession?: ActiveSessionMetrics | null;
  models?: ModelUsage[];
  activity?: ActivityBucket[];
  topSessions?: TopSession[];
};
type TokenUnitMode = 'intl' | 'zh' | 'usd' | 'cny';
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
let telemetryData: TelemetryData | undefined;
let monitorWindow: '24h' | '7d' | '30d' = '7d';
let monitorChartMode: 'context' | 'speed' = 'context';
let monitorUnitMode: TokenUnitMode = loadMonitorUnitMode();
let inspectedSessionId: string | undefined;
let monitorLoading = false;
let telemetrySeq = 0;
let queuedTelemetry: { refreshQuota: boolean } | undefined;
let monitorLastFetchedAt = 0;
let sparklineResizeBound = false;
let activityPeakReset: (() => void) | undefined;
let activityChartEventsBound = false;

const MONITOR_UNIT_KEY = 'agy-session-title.monitor-unit';
const USD_TO_CNY = 7.2;

function loadMonitorUnitMode(): TokenUnitMode {
  try {
    const saved = localStorage.getItem(MONITOR_UNIT_KEY);
    if (saved === 'intl' || saved === 'zh' || saved === 'usd' || saved === 'cny') return saved;
  } catch { /* Sandboxed storage may be unavailable. */ }
  return 'intl';
}

function persistMonitorUnitMode(mode: TokenUnitMode) {
  try { localStorage.setItem(MONITOR_UNIT_KEY, mode); } catch { /* Keep in memory. */ }
}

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
  const selectedCount = selectedItems().length;
  get<HTMLButtonElement>('apply').disabled = busy || !data?.ls.connected || !historyEnabled() || !selectedCount;
  setCopy(applyButton, msg('apply', { count: selectedCount }));
  undoButton.disabled = busy || !data?.ls.connected || !data?.lastBatch?.count;
  if (rollbackArmed && data?.lastBatch?.id !== armedBatchId) {
    rollbackArmed = false;
    armedBatchId = undefined;
  }
  if (undoButton?.dataset) undoButton.dataset.armed = String(rollbackArmed);
  setCopy(undoButton, msg(rollbackArmed ? 'confirmUndo' : 'undo'));
  const previewUnavailable = !historyEnabled() || filter.value === 'locked';
  const previewButton = get<HTMLButtonElement>('preview');
  const canApplyNow = selectedCount > 0 && Boolean(data?.ls.connected) && historyEnabled();
  previewButton.disabled = busy || previewUnavailable;
  previewButton?.classList?.toggle?.('is-secondary', Boolean(preview?.length && canApplyNow));
  const stepStrip = get('step-strip');
  if (stepStrip?.dataset) {
    const step = canApplyNow ? '3' : preview?.length ? '2' : '1';
    stepStrip.dataset.step = step;
    stepStrip.querySelectorAll?.<HTMLElement>('li[data-step-index]').forEach(item => {
      if (item.dataset.stepIndex === step) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
  }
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
  const showSaveAndEnable = data?.settings.mode === 'zero-config' && Boolean(providerInput('kind').value);
  const saveAndEnable = get('save-and-enable');
  if (saveAndEnable) {
    saveAndEnable.hidden = !showSaveAndEnable;
    saveAndEnable.classList?.toggle?.('primary', showSaveAndEnable);
  }
  const saveSubmit = typeof providerForm !== 'undefined'
    ? providerForm?.querySelector?.<HTMLButtonElement>('button[type="submit"]')
    : null;
  saveSubmit?.classList?.toggle?.('is-secondary', showSaveAndEnable);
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
  const usedBytes = utf8Bytes(prefix + fittedTheme);
  if (tag) tag.textContent = prefix;
  if (sample) sample.textContent = fittedTheme;
  if (limit) limit.textContent = `${usedBytes} / ${maxBytes} B`;
  const meterFill = get('preview-byte-fill');
  if (meterFill?.style) {
    const ratio = Math.min(1, usedBytes / maxBytes);
    meterFill.style.inlineSize = `${Math.round(ratio * 100)}%`;
    if (meterFill.dataset) meterFill.dataset.near = String(ratio >= 0.85);
  }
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
  if (typeof syncProviderDisclosure === 'function') syncProviderDisclosure(refreshProvider);
  if (typeof syncMonitorVisibility === 'function') syncMonitorVisibility();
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
  connection.dataset.tone = connected ? 'good' : 'warn';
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
  const pendingCount = data.conversations.filter(row => !row.formatted && !row.locked).length;
  const isNarrow = typeof matchMedia === 'function' && matchMedia('(max-width: 540px)').matches;
  setCopy(get('history-count'), () => pendingCount > 0 ? (isNarrow ? String(pendingCount) : t('pendingCount', { count: pendingCount })) : '');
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
      if (tr.dataset) tr.dataset.selected = String(draft.selected);
    };
    updateRow();
    input.addEventListener('input', () => {
      draft.title = input.value;
      updateRow();
      updateControls();
    });
    check.addEventListener('change', () => {
      draft.selected = check.checked;
      if (tr.dataset) tr.dataset.selected = String(draft.selected);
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
    if (typeof setProviderExpanded === 'function') setProviderExpanded(true, true);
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
    const switched = Boolean(current && current !== active);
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
    if (switched && typeof notice === 'function') {
      const feedback = get('feedback');
      if (feedback && !feedback.hidden && feedback.dataset?.error !== 'true') notice();
    }
    current = active;
    syncIndicator();
    if (active.dataset.view === 'monitor' && typeof ensureMonitorLoaded === 'function') {
      void ensureMonitorLoaded(false);
    }
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activate(tab));
    tab.addEventListener('keydown', event => {
      const visibleTabs = tabs.filter(item => !item.hidden);
      const visibleIndex = visibleTabs.indexOf(tab);
      if (visibleIndex < 0) return;
      let next: HTMLButtonElement;
      switch (event.key) {
        case 'ArrowLeft': next = visibleTabs[(visibleIndex - 1 + visibleTabs.length) % visibleTabs.length]; break;
        case 'ArrowRight': next = visibleTabs[(visibleIndex + 1) % visibleTabs.length]; break;
        case 'Home': next = visibleTabs[0]; break;
        case 'End': next = visibleTabs[visibleTabs.length - 1]; break;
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
    if (typeof renderTelemetry === 'function') renderTelemetry();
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

let providerPanelExpanded = false;
let providerPanelUserToggled = false;
function setProviderExpanded(expanded: boolean, userInitiated = false) {
  if (userInitiated) providerPanelUserToggled = true;
  providerPanelExpanded = expanded;
  const panel = get('provider');
  const toggle = get('toggle-provider-panel');
  const label = get('toggle-provider-label');
  const collapse = get('provider-collapse');
  if (!expanded) {
    if (typeof document !== 'undefined' && collapse?.contains?.(document.activeElement)) {
      toggle?.focus?.({ preventScroll: true });
    }
    const keyField = providerInput('apiKey') as HTMLInputElement | null;
    if (keyField?.type === 'text') setKeyVisibility(false);
  }
  if (panel?.dataset) panel.dataset.expanded = String(expanded);
  toggle?.setAttribute?.('aria-expanded', String(expanded));
  if (label) setCopy(label, msg(expanded ? 'collapseConfig' : 'configureModel'));
  if (collapse) {
    (collapse as HTMLElement & { inert: boolean }).inert = !expanded;
    collapse.setAttribute?.('aria-hidden', String(!expanded));
  }
}
function syncProviderDisclosure(initial = false) {
  if (!data || !initial || providerPanelUserToggled) return;
  setProviderExpanded(data.settings.mode === 'background');
}
get('toggle-provider-panel')?.addEventListener?.('click', () => {
  setProviderExpanded(!providerPanelExpanded, true);
});
setProviderExpanded(false);

/* ==========================================================================
   Context, Quota & TPS Monitor Controller
   ========================================================================== */
const SVG_NS = 'http://www.w3.org/2000/svg';
const CHART_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'];

function formatCompactTokens(value: number, mode: TokenUnitMode = monitorUnitMode) {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (mode === 'zh') {
    const trim = (n: number, digits: number) => String(Number(n.toFixed(digits)));
    if (value >= 100_000_000) return `${trim(value / 100_000_000, value >= 10_000_000_000 ? 0 : value >= 1_000_000_000 ? 1 : 2)}亿`;
    if (value >= 10_000) return `${trim(value / 10_000, value >= 1_000_000 ? 0 : value >= 100_000 ? 1 : 2)}万`;
    return Math.round(value).toLocaleString();
  }
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 100_000_000 ? 0 : value >= 10_000_000 ? 1 : 2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return String(Math.round(value));
}

function isCurrencyMode(mode: TokenUnitMode = monitorUnitMode) {
  return mode === 'usd' || mode === 'cny';
}

function formatCurrency(usd: number | undefined, mode: 'usd' | 'cny' = monitorUnitMode === 'cny' ? 'cny' : 'usd') {
  const sym = mode === 'cny' ? '¥' : '$';
  const amount = (Number.isFinite(usd) && usd! > 0 ? usd! : 0) * (mode === 'cny' ? USD_TO_CNY : 1);
  if (amount <= 0) return `${sym}0.00`;
  if (amount < 0.01) return `<${sym}0.01`;
  if (amount < 100) return `${sym}${amount.toFixed(2)}`;
  if (amount < 1000) return `${sym}${amount.toFixed(1)}`;
  return `${sym}${Math.round(amount).toLocaleString()}`;
}

function formatUsageMetric(tokens: number, costUsd?: number) {
  if (isCurrencyMode()) return formatCurrency(costUsd, monitorUnitMode === 'cny' ? 'cny' : 'usd');
  return formatCompactTokens(tokens, monitorUnitMode);
}

function formatResetDuration(bucket?: QuotaBucket) {
  if (!bucket) return t('quotaUnknownReset');
  if (bucket.remainingFraction >= 0.999) return t('quotaFull');
  const ms = bucket.resetInMs;
  if (ms == null || ms <= 0) return t('quotaUnknownReset');
  const totalMins = Math.max(1, Math.round(ms / 60_000));
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  const dur = days > 0 ? t('durationDaysHours', { d: days, h: hours })
    : hours > 0 ? t('durationHoursMins', { h: hours, m: mins })
    : t('durationMins', { m: mins });
  return t('quotaResetIn', { duration: dur });
}

function quotaToneFor(bucket?: QuotaBucket): 'good' | 'calm' | 'warn' | 'danger' {
  if (!bucket) return 'calm';
  const frac = bucket.remainingFraction;
  if (frac < 0.15) return 'danger';
  if (bucket.paceTone === 'fast_burn' || frac < 0.25) return 'warn';
  if (frac >= 0.5 || bucket.paceTone === 'ahead') return 'good';
  return 'calm';
}

function quotaGradientStops(tone: 'good' | 'calm' | 'warn' | 'danger'): [string, string] {
  if (tone === 'good') return ['var(--chart-2)', 'var(--chart-2-soft)'];
  if (tone === 'warn') return ['var(--chart-4)', 'var(--chart-4-soft)'];
  if (tone === 'danger') return ['var(--chart-5)', 'var(--chart-5-soft)'];
  return ['var(--chart-1)', 'var(--chart-1-soft)'];
}

function healthLabelKey(health: string) {
  if (health === 'critical') return 'healthCritical' as const;
  if (health === 'heavy') return 'healthHeavy' as const;
  if (health === 'warm') return 'healthWarm' as const;
  return 'healthFresh' as const;
}

function healthTone(health: string) {
  if (health === 'critical' || health === 'heavy') return 'danger';
  if (health === 'warm') return 'warn';
  return 'good';
}

function paceMeta(tone: QuotaBucket['paceTone']) {
  if (tone === 'ahead') return { key: 'paceAhead' as const, tone: 'good' };
  if (tone === 'fast_burn') return { key: 'paceFastBurn' as const, tone: 'danger' };
  if (tone === 'on_pace') return { key: 'paceOnPace' as const, tone: 'info' };
  return { key: 'paceUnknown' as const, tone: 'info' };
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function isMonitorEnabled() {
  return data?.settings.monitorEnabled !== false;
}

function syncMonitorVisibility() {
  const tab = get<HTMLButtonElement>('tab-monitor');
  const panel = get('monitor');
  const enabledNow = isMonitorEnabled();
  if (tab) {
    tab.hidden = !enabledNow;
    if (!enabledNow && tab.getAttribute('aria-selected') === 'true') {
      get<HTMLButtonElement>('tab-policy')?.click();
    }
  }
  const disabledNotice = get('monitor-disabled-notice');
  const content = get('monitor-content');
  if (disabledNotice) disabledNotice.hidden = enabledNow;
  if (content) content.hidden = !enabledNow;
  if (!enabledNow) {
    telemetrySeq++;
    queuedTelemetry = undefined;
    telemetryData = undefined;
    inspectedSessionId = undefined;
    monitorLastFetchedAt = 0;
    const pill = get('monitor-pill');
    if (pill) { pill.textContent = ''; delete pill.dataset.health; }
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('resize'));
  if (enabledNow && panel && !panel.hidden && !telemetryData && !monitorLoading) {
    void loadTelemetry(false);
  }
}

async function ensureMonitorLoaded(refreshQuota = false) {
  if (!isMonitorEnabled()) return;
  const stale = Date.now() - monitorLastFetchedAt > 45_000;
  if (telemetryData && !refreshQuota && !stale) return;
  await loadTelemetry(refreshQuota);
}

async function loadTelemetry(refreshQuota = false) {
  if (!isMonitorEnabled()) return;
  if (monitorLoading) {
    queuedTelemetry = { refreshQuota: Boolean(queuedTelemetry?.refreshQuota || refreshQuota) };
    return;
  }
  const seq = ++telemetrySeq;
  monitorLoading = true;
  const panel = get('monitor');
  const overviewPanel = get('monitor-overview-panel');
  const refreshBtn = get<HTMLButtonElement>('monitor-refresh');
  panel?.setAttribute('aria-busy', 'true');
  if (overviewPanel?.dataset && telemetryData) overviewPanel.dataset.updating = 'true';
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.dataset.loading = 'true';
  }
  try {
    const response = await call<TelemetryData>('app_get_telemetry', {
      window: monitorWindow,
      ...(inspectedSessionId && { conversationId: inspectedSessionId }),
      refreshQuota,
    }, 20_000);
    if (seq !== telemetrySeq || !isMonitorEnabled()) return;
    telemetryData = response;
    monitorLastFetchedAt = Date.now();
    renderTelemetry();
  } catch (error) {
    if (seq === telemetrySeq && isMonitorEnabled()) {
      notice(() => errorText(error instanceof ToolError ? error.details : undefined), true);
    }
  } finally {
    monitorLoading = false;
    panel?.setAttribute('aria-busy', 'false');
    if (overviewPanel?.dataset) delete overviewPanel.dataset.updating;
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.dataset.loading = 'false';
    }
    if (queuedTelemetry && isMonitorEnabled()) {
      const next = queuedTelemetry;
      queuedTelemetry = undefined;
      void loadTelemetry(next.refreshQuota);
    }
  }
}

function renderQuotaRings(quota: NonNullable<TelemetryData['quota']>) {
  const grid = get('quota-grid');
  const note = get('quota-status-note');
  if (!grid) return;
  grid.replaceChildren();
  if (quota.status !== 'ok' || !quota.groups.length) {
    if (note) {
      note.hidden = false;
      setCopy(note, msg('quotaUnavailable'));
    }
    return;
  }
  if (note) note.hidden = true;

  quota.groups.forEach((group, groupIndex) => {
    const weekly = group.buckets.find(b => b.window === 'weekly');
    const fiveH = group.buckets.find(b => b.window === '5h');
    const wFrac = weekly ? Math.max(0, Math.min(1, weekly.remainingFraction)) : null;
    const hFrac = fiveH ? Math.max(0, Math.min(1, fiveH.remainingFraction)) : null;
    const wTone = quotaToneFor(weekly);
    const hTone = quotaToneFor(fiveH);
    const [wStop1, wStop2] = quotaGradientStops(wTone);
    const [hStop1, hStop2] = quotaGradientStops(hTone);

    const card = document.createElement('div');
    card.className = 'quota-card';

    // Apple Watch Concentric Jewel Dual Ring SVG (uses SVG transform so reduced-motion never breaks geometry)
    const ringWrap = document.createElement('div');
    ringWrap.className = 'quota-ring-wrap';
    const svg = svgEl('svg', { class: 'quota-ring-svg', viewBox: '0 0 96 96', 'aria-hidden': 'true' });
    const defs = svgEl('defs');
    const wGradId = `qg-w-${groupIndex}`;
    const hGradId = `qg-h-${groupIndex}`;
    const wGrad = svgEl('linearGradient', { id: wGradId, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
    wGrad.append(svgEl('stop', { offset: '0%', 'stop-color': wStop1 }), svgEl('stop', { offset: '100%', 'stop-color': wStop2 }));
    const hGrad = svgEl('linearGradient', { id: hGradId, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
    hGrad.append(svgEl('stop', { offset: '0%', 'stop-color': hStop1 }), svgEl('stop', { offset: '100%', 'stop-color': hStop2 }));
    defs.append(wGrad, hGrad);
    svg.append(defs);

    const rOuter = 42;
    const rInner = 32;
    const cOuter = 2 * Math.PI * rOuter;
    const cInner = 2 * Math.PI * rInner;
    svg.append(
      svgEl('circle', { class: 'ring-track', cx: 48, cy: 48, r: rOuter, 'stroke-width': 6.5 }),
      svgEl('circle', { class: 'ring-track', cx: 48, cy: 48, r: rInner, 'stroke-width': 5.5 }),
    );
    if (wFrac !== null) {
      svg.append(svgEl('circle', {
        class: 'ring-arc', cx: 48, cy: 48, r: rOuter, 'stroke-width': 6.5,
        transform: 'rotate(-90 48 48)',
        stroke: `url(#${wGradId})`,
        'stroke-dasharray': cOuter.toFixed(2),
        'stroke-dashoffset': (cOuter * (1 - wFrac)).toFixed(2),
      }));
    }
    if (hFrac !== null) {
      svg.append(svgEl('circle', {
        class: 'ring-arc', cx: 48, cy: 48, r: rInner, 'stroke-width': 5.5,
        transform: 'rotate(-90 48 48)',
        stroke: `url(#${hGradId})`,
        'stroke-dasharray': cInner.toFixed(2),
        'stroke-dashoffset': (cInner * (1 - hFrac)).toFixed(2),
      }));
    }
    // Luminous Calibration Bead on outer weekly ring
    if (weekly?.expectedRemaining != null && weekly.expectedRemaining > 0.02 && weekly.expectedRemaining < 0.98) {
      const angle = (-Math.PI / 2) + (weekly.expectedRemaining * 2 * Math.PI);
      const bx = (48 + Math.cos(angle) * rOuter).toFixed(1);
      const by = (48 + Math.sin(angle) * rOuter).toFixed(1);
      svg.append(
        svgEl('circle', { class: 'ring-pace-bead-halo', cx: bx, cy: by, r: 4.4 }),
        svgEl('circle', { class: 'ring-pace-bead-core', cx: bx, cy: by, r: 2.3 }),
      );
    }
    const center = document.createElement('div');
    center.className = 'quota-ring-center';
    const pct = document.createElement('span');
    pct.className = 'quota-ring-pct num';
    pct.textContent = wFrac !== null ? `${Math.round(wFrac * 100)}%` : hFrac !== null ? `${Math.round(hFrac * 100)}%` : '—';
    const sub = document.createElement('span');
    sub.className = 'quota-ring-sub num';
    sub.textContent = wFrac !== null ? '7D' : '5H';
    center.append(pct, sub);
    ringWrap.append(svg, center);

    // Right Details
    const details = document.createElement('div');
    details.className = 'quota-details';
    const head = document.createElement('div');
    head.className = 'quota-card-head';
    const nameEl = document.createElement('span');
    nameEl.className = 'quota-group-name';
    nameEl.textContent = group.name;
    nameEl.title = group.name;
    const primaryBucket = weekly ?? fiveH;
    const pace = paceMeta(primaryBucket?.paceTone ?? 'unknown');
    const paceBadge = document.createElement('span');
    paceBadge.className = 'status';
    paceBadge.dataset.tone = pace.tone;
    setCopy(paceBadge, msg(pace.key));
    head.append(nameEl, paceBadge);
    details.append(head);

    const bucketRows: Array<[QuotaBucket | undefined, 'quota5h' | 'quotaWeekly', 'good' | 'calm' | 'warn' | 'danger']> = [
      [fiveH, 'quota5h', hTone],
      [weekly, 'quotaWeekly', wTone],
    ];
    for (const [bucket, labelKey, tone] of bucketRows) {
      if (!bucket) continue;
      const frac = Math.max(0, Math.min(1, bucket.remainingFraction));
      const [c1, c2] = quotaGradientStops(tone);
      const row = document.createElement('div');
      row.className = 'quota-bucket-row';
      const meta = document.createElement('div');
      meta.className = 'quota-bucket-meta';
      const left = document.createElement('span');
      left.className = 'num';
      setCopy(left, () => `${t(labelKey)} · ${t('quotaRemaining', { pct: Math.round(frac * 100) })}`);
      const right = document.createElement('span');
      right.className = 'muted num';
      setCopy(right, () => formatResetDuration(bucket));
      meta.append(left, right);
      const track = document.createElement('div');
      track.className = 'quota-mini-bar';
      const fill = document.createElement('span');
      fill.className = 'quota-mini-fill';
      fill.style.inlineSize = `${Math.round(frac * 100)}%`;
      fill.style.background = `linear-gradient(90deg, ${c1}, ${c2})`;
      track.append(fill);
      row.append(meta, track);
      details.append(row);
    }

    card.append(ringWrap, details);
    grid.append(card);
  });
}

function buildSmoothPath(points: Array<{ x: number; y: number }>) {
  if (!points.length) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const midX = (prev.x + curr.x) / 2;
    d += ` C ${midX.toFixed(1)} ${prev.y.toFixed(1)}, ${midX.toFixed(1)} ${curr.y.toFixed(1)}, ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
  }
  return d;
}

/**
 * Evaluates the exact Y coordinate on our smooth cubic-Bezier polyline at any horizontal X.
 * Keeps the scrubber dot glued to the rendered curve at 120Hz without snapping or lag.
 */
function sampleSmoothY(points: Array<{ x: number; y: number }>, targetX: number): number {
  if (!points.length) return 0;
  if (points.length === 1 || targetX <= points[0].x) return points[0].y;
  const last = points[points.length - 1];
  if (targetX >= last.x) return last.y;

  let seg = 0;
  for (let i = 1; i < points.length; i++) {
    if (targetX <= points[i].x) { seg = i - 1; break; }
  }
  const p0 = points[seg];
  const p1 = points[seg + 1];
  const span = p1.x - p0.x;
  if (span <= 0.0001) return p1.y;
  const midX = (p0.x + p1.x) / 2;
  // Binary search t in [0, 1] where cubic Bezier x(t) === targetX (x(t) is strictly monotonic)
  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 10; iter++) {
    const tVal = (lo + hi) / 2;
    const u = 1 - tVal;
    const xAt = u * u * u * p0.x + 3 * u * u * tVal * midX + 3 * u * tVal * tVal * midX + tVal * tVal * tVal * p1.x;
    if (xAt < targetX) lo = tVal;
    else hi = tVal;
  }
  const tMid = (lo + hi) / 2;
  const u = 1 - tMid;
  return u * u * u * p0.y + 3 * u * u * tMid * p0.y + 3 * u * tMid * tMid * p1.y + tMid * tMid * tMid * p1.y;
}

function renderSpeedGauge(session: ActiveSessionMetrics) {
  const card = get('speed-gauge-card');
  const arc = get('speed-arc');
  const needle = get('speed-needle');
  const valEl = get('speed-latest-val');
  const metaEl = get('speed-meta');
  if (!card || !valEl || !metaEl) return;

  const displayTps = session.latestTps ?? session.avgTps;
  if (displayTps == null) {
    delete card.dataset.speed;
    valEl.textContent = '—';
    setCopy(metaEl, msg('speedUnavailable'));
    arc?.setAttribute('stroke-dashoffset', '102');
    needle?.setAttribute('transform', 'rotate(-118 32 34)');
    return;
  }
  const ratio = Math.max(0.04, Math.min(1, displayTps / 140));
  card.dataset.speed = displayTps >= 80 ? 'fast' : displayTps < 25 ? 'slow' : 'normal';
  valEl.textContent = displayTps.toFixed(1);
  setCopy(metaEl, msg('speedMeta', {
    avg: session.avgTps != null ? session.avgTps.toFixed(1) : '—',
    peak: session.peakTps != null ? session.peakTps.toFixed(1) : '—',
  }));
  const dashLen = 102;
  arc?.setAttribute('stroke-dashoffset', (dashLen * (1 - ratio)).toFixed(1));
  const deg = -118 + ratio * 236;
  needle?.setAttribute('transform', `rotate(${deg.toFixed(1)} 32 34)`);
}

function renderSparkline(session: ActiveSessionMetrics) {
  const mount = get('sparkline-mount');
  const readout = get('sparkline-readout');
  const legendPrimary = get('spark-legend-primary');
  if (!mount) return;
  mount.replaceChildren();
  const points = session.timeline;
  if (!points.length) return;

  if (!sparklineResizeBound && typeof ResizeObserver !== 'undefined') {
    sparklineResizeBound = true;
    let lastW = Math.round(mount.clientWidth || 0);
    const ro = new ResizeObserver(() => {
      const nextW = Math.round(mount.clientWidth || 0);
      if (nextW > 0 && Math.abs(nextW - lastW) >= 8 && telemetryData?.activeSession) {
        lastW = nextW;
        renderSparkline(telemetryData.activeSession);
      }
    });
    ro.observe(mount);
  }

  const isSpeed = monitorChartMode === 'speed';
  const tokenDisplayMode: TokenUnitMode = monitorUnitMode === 'zh' ? 'zh' : 'intl';
  if (legendPrimary) setCopy(legendPrimary, msg(isSpeed ? 'chartLegendSpeed' : 'chartLegendCtx'));
  get('chart-mode-toggle')?.querySelectorAll<HTMLButtonElement>('.chart-mode-btn').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.chartMode === monitorChartMode));
  });

  // 1:1 pixel viewBox matching real container width so circles never stretch and scrubbing is pixel-exact
  const measuredW = Math.round(mount.clientWidth || 0);
  const W = Math.max(260, measuredW || 560);
  const H = 148;
  const padX = 10;
  const padRight = 64;
  const padTop = 16;
  const padBottom = 14;
  const plotW = Math.max(80, W - padX - padRight);
  const plotH = H - padTop - padBottom;

  const primaryStroke = isSpeed
    ? 'var(--chart-3)'
    : session.health === 'heavy' || session.health === 'critical'
      ? 'var(--chart-5)'
      : session.health === 'warm'
        ? 'var(--chart-4)'
        : 'var(--chart-1)';

  const maxPrimary = isSpeed
    ? Math.max(60, ...points.map(p => p.tps ?? 0), 1)
    : Math.max(session.contextWindowTokens * 0.25, ...points.map(p => p.contextTokens), 1);

  const primaryCoords = points.map((p, idx) => {
    const val = isSpeed ? (p.tps ?? session.avgTps ?? 0) : p.contextTokens;
    return {
      x: points.length === 1 ? padX + plotW / 2 : padX + (idx / (points.length - 1)) * plotW,
      y: padTop + plotH * (1 - Math.min(1, val / maxPrimary)),
    };
  });
  const cacheCoords = points.map((p, idx) => ({
    x: primaryCoords[idx].x,
    y: padTop + plotH * (1 - Math.max(0, Math.min(1, p.cacheHitRate))),
  }));

  const svg = svgEl('svg', {
    class: 'sparkline-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'slider',
    tabindex: '0',
    'aria-label': t('sparklineTitle'),
    'aria-valuemin': 1,
    'aria-valuemax': points.length,
    'aria-valuenow': points.length,
  });

  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'ctx-area-grad', x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.append(
    svgEl('stop', { offset: '0%', 'stop-color': primaryStroke, 'stop-opacity': '0.24' }),
    svgEl('stop', { offset: '100%', 'stop-color': primaryStroke, 'stop-opacity': '0.01' }),
  );
  defs.append(grad);
  svg.append(defs);

  // Subtle horizontal guide lines + authentic primary-metric right-axis labels
  const topAxisLabel = isSpeed ? `${Math.round(maxPrimary)} t/s` : formatCompactTokens(maxPrimary, tokenDisplayMode);
  const midAxisLabel = isSpeed ? `${Math.round(maxPrimary / 2)} t/s` : formatCompactTokens(maxPrimary / 2, tokenDisplayMode);
  for (const [frac, label] of [[0, topAxisLabel], [0.5, midAxisLabel], [1, '0']] as const) {
    const y = (padTop + plotH * frac).toFixed(1);
    svg.append(svgEl('line', { class: 'spark-grid-line', x1: padX, y1: y, x2: W - padRight, y2: y }));
    const lbl = svgEl('text', { class: 'spark-axis-label', x: W - padRight + 12, y: Number(y) + 4 });
    lbl.textContent = label;
    svg.append(lbl);
  }

  const linePath = buildSmoothPath(primaryCoords);
  const first = primaryCoords[0];
  const last = primaryCoords[primaryCoords.length - 1];
  if (points.length > 1) {
    const areaD = `${linePath} L ${last.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${first.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;
    svg.append(svgEl('path', { d: areaD, fill: 'url(#ctx-area-grad)' }));
  }
  svg.append(
    svgEl('path', { class: 'spark-primary-line', d: linePath, stroke: primaryStroke }),
    svgEl('path', { class: 'spark-cache-line', d: buildSmoothPath(cacheCoords) }),
  );

  // Default anchor on latest step (Apple Stocks precision instrument feel)
  const crosshair = svgEl('line', { class: 'spark-crosshair', x1: last.x, y1: padTop, x2: last.x, y2: padTop + plotH });
  const primaryDot = svgEl('circle', { class: 'spark-focus-dot', cx: last.x, cy: last.y, r: 4.5, stroke: primaryStroke });
  const cacheDot = svgEl('circle', { class: 'spark-focus-cache', cx: last.x, cy: cacheCoords[cacheCoords.length - 1].y, r: 3.5 });
  svg.append(crosshair, primaryDot, cacheDot);

  let activeIndex = points.length - 1;
  let dragging = false;

  const updateReadout = (idx: number) => {
    activeIndex = Math.max(0, Math.min(points.length - 1, idx));
    const p = points[activeIndex];
    const tpsText = p.tps != null ? `${p.tps.toFixed(1)} tok/s` : `${formatCompactTokens(p.outputTokens, tokenDisplayMode)} out`;
    const summaryText = () => t('sparklineStep', {
      step: p.step,
      ctx: formatCompactTokens(p.contextTokens, tokenDisplayMode),
      cache: Math.round(p.cacheHitRate * 100),
      tps: tpsText,
    });
    svg.setAttribute('aria-valuenow', String(activeIndex + 1));
    svg.setAttribute('aria-valuetext', summaryText());
    if (readout) setCopy(readout, summaryText);
  };

  const setPoint = (idx: number) => {
    const clamped = Math.max(0, Math.min(points.length - 1, idx));
    const c = primaryCoords[clamped];
    const k = cacheCoords[clamped];
    crosshair.setAttribute('x1', c.x.toFixed(1));
    crosshair.setAttribute('x2', c.x.toFixed(1));
    primaryDot.setAttribute('cx', c.x.toFixed(1));
    primaryDot.setAttribute('cy', c.y.toFixed(1));
    cacheDot.setAttribute('cx', k.x.toFixed(1));
    cacheDot.setAttribute('cy', k.y.toFixed(1));
    updateReadout(clamped);
  };

  const scrubAtClientX = (clientX: number) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    // Map clientX strictly into the plot area [first.x, last.x] (never over the right axis labels)
    const svgX = ((clientX - rect.left) / rect.width) * W;
    const minX = first.x;
    const maxX = last.x;
    const clampedX = Math.max(minX, Math.min(maxX, svgX));
    const py = sampleSmoothY(primaryCoords, clampedX);
    const cy = sampleSmoothY(cacheCoords, clampedX);
    crosshair.setAttribute('x1', clampedX.toFixed(1));
    crosshair.setAttribute('x2', clampedX.toFixed(1));
    primaryDot.setAttribute('cx', clampedX.toFixed(1));
    primaryDot.setAttribute('cy', py.toFixed(1));
    cacheDot.setAttribute('cx', clampedX.toFixed(1));
    cacheDot.setAttribute('cy', cy.toFixed(1));

    const span = maxX - minX;
    const nearestIdx = span > 0 ? Math.round(((clampedX - minX) / span) * (points.length - 1)) : 0;
    if (nearestIdx !== activeIndex) updateReadout(nearestIdx);
  };

  svg.addEventListener('pointerdown', (event: PointerEvent) => {
    dragging = true;
    svg.setPointerCapture?.(event.pointerId);
    scrubAtClientX(event.clientX);
  });
  svg.addEventListener('pointermove', (event: PointerEvent) => {
    scrubAtClientX(event.clientX);
  });
  svg.addEventListener('pointerup', (event: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    svg.releasePointerCapture?.(event.pointerId);
  });
  svg.addEventListener('pointercancel', () => {
    dragging = false;
    setPoint(points.length - 1);
  });
  svg.addEventListener('pointerleave', () => {
    if (!dragging) setPoint(points.length - 1);
  });
  svg.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); setPoint(activeIndex - 1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); setPoint(activeIndex + 1); }
    else if (event.key === 'Home') { event.preventDefault(); setPoint(0); }
    else if (event.key === 'End') { event.preventDefault(); setPoint(points.length - 1); }
  });

  setPoint(points.length - 1);
  mount.append(svg);
}

function bucketLocalLabel(bucket: ActivityBucket, win: '24h' | '7d' | '30d') {
  if (!bucket.endMs) return bucket.label;
  const d = new Date(bucket.endMs);
  if (win === '24h') return `${String(d.getHours()).padStart(2, '0')}h`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function aggregateActivityForDisplay(activity: ActivityBucket[], win: '24h' | '7d' | '30d'): ActivityBucket[] {
  if (!activity.length) return [];
  const targetCols = win === '24h' ? 8 : win === '30d' ? 8 : 7;
  const step = activity.length > targetCols ? Math.ceil(activity.length / targetCols) : 1;
  if (step === 1) return activity.map(b => ({ ...b, label: bucketLocalLabel(b, win) }));
  const grouped: ActivityBucket[] = [];
  for (let i = 0; i < activity.length; i += step) {
    const slice = activity.slice(i, i + step);
    const last = slice[slice.length - 1];
    grouped.push({
      key: last.key,
      label: bucketLocalLabel(last, win),
      startMs: slice[0].startMs,
      endMs: last.endMs,
      requests: slice.reduce((s, b) => s + b.requests, 0),
      totalTokens: slice.reduce((s, b) => s + b.totalTokens, 0),
      cacheReadTokens: slice.reduce((s, b) => s + b.cacheReadTokens, 0),
      freshInputTokens: slice.reduce((s, b) => s + b.freshInputTokens, 0),
      outputTokens: slice.reduce((s, b) => s + b.outputTokens, 0),
      estimatedCostUsd: slice.reduce((s, b) => s + (b.estimatedCostUsd ?? 0), 0),
    });
  }
  return grouped;
}

function rangeLabelKey(win: '24h' | '7d' | '30d') {
  return win === '24h' ? 'range24h' as const : win === '30d' ? 'range30d' as const : 'range7d' as const;
}

function renderTelemetry() {
  if (!telemetryData || !telemetryData.enabled) return;
  const { quota, summary, activeSession, models = [], activity = [], topSessions = [] } = telemetryData;
  const winKey = rangeLabelKey(telemetryData.window);

  const updated = get('monitor-updated');
  if (updated && telemetryData.generatedAt) {
    const timeStr = new Date(telemetryData.generatedAt).toLocaleTimeString(uiLanguage(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setCopy(updated, msg('monitorUpdated', { time: timeStr }));
  }

  // Keep range & unit pill pressed state synchronized
  get('monitor-range')?.querySelectorAll<HTMLButtonElement>('.range-btn').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.window === telemetryData?.window));
  });
  get('monitor-unit')?.querySelectorAll<HTMLButtonElement>('.unit-btn').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.unit === monitorUnitMode));
  });

  const capacityUnit: TokenUnitMode = monitorUnitMode === 'zh' ? 'zh' : 'intl';
  const currencyMode = isCurrencyMode();

  // Tab live pill
  const tabPill = get('monitor-pill');
  if (tabPill) {
    if (activeSession) {
      tabPill.textContent = `${Math.round(activeSession.contextPercent)}%`;
      tabPill.dataset.health = activeSession.health;
    } else {
      tabPill.textContent = '';
      delete tabPill.dataset.health;
    }
  }

  if (quota) renderQuotaRings(quota);

  // Usage Overview Scope Header & Empty Gate
  const overviewScope = get('overview-scope-meta');
  const overviewEmpty = get('overview-empty');
  const overviewBody = get('overview-body');
  const hasOverviewData = Boolean(summary && summary.totalRequests > 0);
  if (overviewScope) {
    setCopy(overviewScope, () => t(currencyMode ? 'overviewScopeCostMeta' : 'overviewScopeMeta', {
      range: t(winKey),
      count: summary?.totalSessions ?? 0,
    }));
  }
  if (overviewEmpty) overviewEmpty.hidden = hasOverviewData;
  if (overviewBody) overviewBody.hidden = !hasOverviewData;

  // Session switcher dropdown (concise, never chops percentage in half)
  const picker = get<HTMLSelectElement>('monitor-session-select');
  if (picker) {
    const optionsList: Array<{ id: string; label: string }> = [];
    const seen = new Set<string>();
    const addOpt = (id: string, title: string, pct: number) => {
      if (seen.has(id)) return;
      seen.add(id);
      const raw = title || t('untitled');
      const short = raw.length > 16 ? `${raw.slice(0, 15)}…` : raw;
      optionsList.push({ id, label: `${short} · ${Math.round(pct)}%` });
    };
    if (activeSession) addOpt(activeSession.conversationId, activeSession.title, activeSession.contextPercent);
    for (const s of topSessions) addOpt(s.conversationId, s.title, s.contextPercent);
    picker.replaceChildren(...optionsList.map(opt => new Option(opt.label, opt.id)));
    if (activeSession) picker.value = activeSession.conversationId;
    picker.hidden = !optionsList.length;
  }

  // Active Session Context Window & Live TPS Speedometer
  const ctxPanel = get('monitor-context-panel');
  const ctxEmpty = get('context-empty');
  const ctxBody = get('context-body');
  const healthBadge = get('context-health-badge');
  if (!activeSession) {
    if (ctxPanel?.dataset) ctxPanel.dataset.health = 'fresh';
    if (ctxEmpty) ctxEmpty.hidden = false;
    if (ctxBody) ctxBody.hidden = true;
    if (healthBadge) healthBadge.hidden = true;
  } else {
    if (ctxPanel?.dataset) ctxPanel.dataset.health = activeSession.health;
    if (ctxEmpty) ctxEmpty.hidden = true;
    if (ctxBody) ctxBody.hidden = false;
    if (healthBadge) {
      healthBadge.hidden = false;
      healthBadge.dataset.tone = healthTone(activeSession.health);
      setCopy(healthBadge, msg(healthLabelKey(activeSession.health)));
    }
    const titleNode = get('context-session-title');
    if (titleNode) {
      const displayTitle = activeSession.title || t('untitled');
      titleNode.textContent = displayTitle;
      titleNode.title = displayTitle;
    }
    const modelChip = get('context-session-model');
    if (modelChip) {
      modelChip.textContent = activeSession.model;
      modelChip.title = activeSession.model;
    }
    get('context-used-big').textContent = formatCompactTokens(activeSession.currentContextTokens, capacityUnit);
    get('context-window-meta').textContent = `/ ${formatCompactTokens(activeSession.contextWindowTokens, capacityUnit)}`;
    const pctEl = get('context-percent-pill');
    pctEl.textContent = `${activeSession.contextPercent.toFixed(1)}%`;
    pctEl.dataset.health = activeSession.health;
    setCopy(get('context-steps-meta'), () => {
      const base = t('sessionStepsMeta', {
        steps: activeSession.requests,
        tools: activeSession.toolCalls,
        cache: Math.round(activeSession.sessionCacheHitRate * 100),
      });
      return currencyMode && activeSession.sessionCostUsd != null
        ? `${base} · ≈${formatCurrency(activeSession.sessionCostUsd)}`
        : base;
    });

    // Storage bar strictly equals Cached + Fresh (= currentContextTokens), matching % and Free 100%
    const win = Math.max(1, activeSession.contextWindowTokens);
    const cachedPct = Math.min(100, (activeSession.cacheReadTokens / win) * 100);
    const freshPct = Math.min(100 - cachedPct, (activeSession.freshInputTokens / win) * 100);
    get('bar-cached').style.inlineSize = `${cachedPct.toFixed(2)}%`;
    get('bar-fresh').style.inlineSize = `${freshPct.toFixed(2)}%`;
    get('leg-cached').textContent = formatCompactTokens(activeSession.cacheReadTokens, capacityUnit);
    get('leg-fresh').textContent = formatCompactTokens(activeSession.freshInputTokens, capacityUnit);
    get('leg-output').textContent = formatCompactTokens(activeSession.outputTokens, capacityUnit);
    get('leg-free').textContent = formatCompactTokens(Math.max(0, win - activeSession.currentContextTokens), capacityUnit);
    renderSpeedGauge(activeSession);
    renderSparkline(activeSession);
  }

  // 4-Tile KPI Strip (nested in Usage Overview; adapts seamlessly to M/B, 万/亿, $, ¥)
  if (summary) {
    get('kpi-requests').textContent = summary.totalRequests.toLocaleString();
    const avgPerSession = summary.totalSessions > 0 ? Math.max(1, Math.round(summary.totalRequests / summary.totalSessions)) : 0;
    setCopy(get('kpi-requests-sub'), avgPerSession > 0
      ? msg('kpiAvgPerSession', { avg: avgPerSession })
      : msg('kpiSessionsSub', { count: summary.totalSessions }));
    const tokensLabel = get('kpi-tokens-label');
    if (tokensLabel) setCopy(tokensLabel, msg(currencyMode ? 'kpiEstCost' : 'kpiTokens'));
    get('kpi-tokens').textContent = formatUsageMetric(summary.totalTokens, summary.estimatedCostUsd);
    setCopy(get('kpi-tokens-sub'), msg('kpiFreshSub', {
      fresh: currencyMode
        ? formatCurrency(summary.freshInputCostUsd)
        : formatCompactTokens(summary.freshInputTokens, monitorUnitMode),
      out: currencyMode
        ? formatCurrency(summary.outputCostUsd)
        : formatCompactTokens(summary.outputTokens, monitorUnitMode),
    }));
    get('kpi-cache').textContent = `${Math.round(summary.cacheHitRate * 100)}%`;
    setCopy(get('kpi-cache-sub'), currencyMode
      ? msg('kpiCacheSavedCostSub', { saved: formatCurrency(summary.cacheSavedUsd) })
      : msg('kpiCacheSavedSub', { saved: formatCompactTokens(summary.cacheReadTokens, monitorUnitMode) }));
    if (summary.avgTps != null) {
      get('kpi-speed').textContent = `${summary.avgTps.toFixed(1)} tok/s`;
      setCopy(get('kpi-speed-sub'), msg('kpiSpeedSub', {
        peak: summary.peakTps != null ? `${summary.peakTps.toFixed(1)}` : '—',
        tools: summary.toolCalls.toLocaleString(),
      }));
    } else {
      get('kpi-speed').textContent = summary.toolCalls.toLocaleString();
      setCopy(get('kpi-speed-sub'), msg('kpiToolsOnlySub', {
        tools: summary.toolCalls.toLocaleString(),
        rate: (summary.errorRate * 100).toFixed(1),
      }));
    }
  }

  // Model Breakdown (top 4 + accurate "Other" bucket, clear cache & tok/s labels)
  const modelBar = get('model-share-bar');
  const modelList = get('model-list');
  if (modelBar && modelList) {
    modelBar.replaceChildren();
    modelList.replaceChildren();
    if (!models.length) {
      const li = document.createElement('li');
      li.className = 'monitor-empty muted';
      setCopy(li, msg('monitorEmpty'));
      modelList.append(li);
    } else {
      const shown = models.slice(0, 4);
      const rest = models.slice(4);
      const rowsToRender = [...shown];
      if (rest.length) {
        const restTotal = rest.reduce((s, m) => s + m.totalTokens, 0);
        const restCached = rest.reduce((s, m) => s + m.cacheReadTokens, 0);
        const restFresh = rest.reduce((s, m) => s + m.freshInputTokens, 0);
        rowsToRender.push({
          model: '__other__',
          displayName: t('otherModels'),
          requests: rest.reduce((s, m) => s + m.requests, 0),
          totalTokens: restTotal,
          freshInputTokens: restFresh,
          cacheReadTokens: restCached,
          outputTokens: rest.reduce((s, m) => s + m.outputTokens, 0),
          estimatedCostUsd: rest.reduce((s, m) => s + (m.estimatedCostUsd ?? 0), 0),
          cacheHitRate: restCached / (restCached + restFresh) || 0,
          avgTps: null,
          share: rest.reduce((s, m) => s + m.share, 0),
        });
      }
      rowsToRender.forEach((item, index) => {
        const color = CHART_COLORS[index % CHART_COLORS.length];
        const seg = document.createElement('span');
        seg.className = 'seg';
        seg.style.inlineSize = `${(item.share * 100).toFixed(2)}%`;
        seg.style.backgroundColor = color;
        modelBar.append(seg);

        const li = document.createElement('li');
        li.className = 'model-row';
        const dot = document.createElement('i');
        dot.className = 'dot';
        dot.style.backgroundColor = color;
        const name = document.createElement('span');
        name.className = 'model-name';
        name.textContent = item.displayName;
        name.title = item.model;
        const stats = document.createElement('span');
        stats.className = 'model-stats num';
        const tpsBit = item.avgTps != null ? ` · ${item.avgTps.toFixed(0)} tok/s` : '';
        stats.textContent = `${formatUsageMetric(item.totalTokens, item.estimatedCostUsd)} · ${t('cacheShort', { pct: Math.round(item.cacheHitRate * 100) })}${tpsBit}`;
        li.append(dot, name, stats);
        modelList.append(li);
      });
    }
  }

  // Luminous Activity Rhythm Bars (defaults to & auto-resets on mouse leave to the highest bar in range)
  const activityEl = get('activity-chart');
  const activityReadout = get('activity-readout');
  if (activityEl) {
    activityEl.replaceChildren();
    const displayBuckets = aggregateActivityForDisplay(activity, telemetryData.window);
    const maxTok = Math.max(1, ...displayBuckets.map(b => b.totalTokens));
    const labelStride = displayBuckets.length > 10 ? 3 : displayBuckets.length > 7 ? 2 : 1;
    const cols: HTMLButtonElement[] = [];

    // Find the highest bar in the current range (tie-break by requests, then more recent)
    let peakIdx = displayBuckets.length - 1;
    let peakScore = -1;
    let peakReqs = -1;
    displayBuckets.forEach((b, idx) => {
      if (b.totalTokens > peakScore || (b.totalTokens === peakScore && b.requests >= peakReqs)) {
        peakScore = b.totalTokens;
        peakReqs = b.requests;
        peakIdx = idx;
      }
    });
    if (peakScore <= 0 && peakReqs <= 0) peakIdx = Math.max(0, displayBuckets.length - 1);

    let activeIdx = peakIdx;

    const activateCol = (idx: number, focusIt = false) => {
      activeIdx = Math.max(0, Math.min(cols.length - 1, idx));
      cols.forEach((c, i) => {
        const on = i === activeIdx;
        if (on) c.dataset.active = 'true';
        else delete c.dataset.active;
        c.tabIndex = on ? 0 : -1;
      });
      const b = displayBuckets[activeIdx];
      if (b && activityReadout) {
        setCopy(activityReadout, msg('activityTooltip', {
          label: b.label, requests: b.requests, tokens: formatUsageMetric(b.totalTokens, b.estimatedCostUsd),
        }));
      }
      if (focusIt) cols[activeIdx]?.focus();
    };

    activityPeakReset = () => {
      if (cols.length) activateCol(peakIdx);
    };
    if (!activityChartEventsBound) {
      activityChartEventsBound = true;
      activityEl.addEventListener('pointerleave', () => activityPeakReset?.());
      activityEl.addEventListener('focusout', (event: FocusEvent) => {
        const nextFocus = event.relatedTarget as Node | null;
        if (!nextFocus || !activityEl.contains(nextFocus)) activityPeakReset?.();
      });
    }

    displayBuckets.forEach((bucket, index) => {
      const col = document.createElement('button');
      col.type = 'button';
      col.className = 'activity-col';
      col.tabIndex = index === peakIdx ? 0 : -1;
      if (index === peakIdx && bucket.totalTokens > 0) col.dataset.peak = 'true';
      col.setAttribute('aria-label', t('activityTooltip', {
        label: bucket.label, requests: bucket.requests, tokens: formatUsageMetric(bucket.totalTokens, bucket.estimatedCostUsd),
      }));
      const topVal = document.createElement('span');
      topVal.className = 'activity-top-val num';
      topVal.textContent = bucket.requests > 0 ? String(bucket.requests) : '';
      const track = document.createElement('span');
      track.className = 'activity-bar-track';
      const bar = document.createElement('span');
      bar.className = 'activity-bar';
      const pct = bucket.totalTokens > 0 ? Math.max(10, Math.round((bucket.totalTokens / maxTok) * 100)) : 4;
      bar.style.blockSize = `${pct}%`;
      if (bucket.totalTokens <= 0) bar.dataset.empty = 'true';
      track.append(bar);
      const lbl = document.createElement('span');
      lbl.className = 'activity-label num';
      lbl.textContent = index % labelStride === 0 || index === displayBuckets.length - 1 ? bucket.label : '';
      col.append(topVal, track, lbl);
      col.addEventListener('pointerenter', () => activateCol(index));
      col.addEventListener('focus', () => activateCol(index));
      col.addEventListener('click', () => activateCol(index));
      col.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); activateCol(index - 1, true); }
        else if (event.key === 'ArrowRight') { event.preventDefault(); activateCol(index + 1, true); }
        else if (event.key === 'Home') { event.preventDefault(); activateCol(0, true); }
        else if (event.key === 'End') { event.preventDefault(); activateCol(cols.length - 1, true); }
      });
      cols.push(col);
      activityEl.append(col);
    });
    if (cols.length) activateCol(peakIdx);
  }

  // Integrated Quick-Switch Shelf inside Session Inspector (Scoped cleanly to active window)
  const sessionShelf = get('session-shelf');
  const topHeading = get('top-sessions-heading');
  const topList = get('top-sessions-list');
  if (topHeading) setCopy(topHeading, () => t('topSessionsScoped', { range: t(winKey) }));
  if (sessionShelf) sessionShelf.hidden = !topSessions.length;
  if (topList) {
    topList.replaceChildren();
    for (const session of topSessions.slice(0, 5)) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'session-rank-btn';
      if (activeSession?.conversationId === session.conversationId) btn.setAttribute('aria-current', 'true');
      const titleEl = document.createElement('span');
      titleEl.className = 'session-rank-title';
      titleEl.textContent = session.title || t('untitled');
      const metaEl = document.createElement('span');
      metaEl.className = 'session-rank-meta num';
      const peakStr = t('peakShort', { val: formatCompactTokens(session.peakContextTokens, capacityUnit) });
      const midStr = currencyMode && session.estimatedCostUsd != null
        ? `≈${formatCurrency(session.estimatedCostUsd)}`
        : t('cacheShort', { pct: Math.round(session.cacheHitRate * 100) });
      const tpsStr = session.avgTps != null ? ` · ${session.avgTps.toFixed(0)} tok/s` : '';
      metaEl.textContent = `${peakStr} (${Math.round(session.contextPercent)}%) · ${midStr}${tpsStr}`;
      const barTrack = document.createElement('span');
      barTrack.className = 'session-rank-bar';
      const barFill = document.createElement('span');
      barFill.className = 'session-rank-fill';
      barFill.dataset.health = session.health;
      barFill.style.inlineSize = `${Math.max(3, Math.min(100, session.contextPercent)).toFixed(1)}%`;
      barTrack.append(barFill);
      btn.append(titleEl, metaEl, barTrack);
      btn.addEventListener('click', () => {
        inspectedSessionId = session.conversationId;
        void loadTelemetry(false);
        const panelEl = get('monitor-context-panel');
        const rect = panelEl?.getBoundingClientRect?.();
        if (rect && rect.top < 12) {
          const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
          panelEl.scrollIntoView?.({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
        }
      });
      li.append(btn);
      topList.append(li);
    }
  }
}

get('monitor-unit')?.addEventListener?.('click', (event: Event) => {
  const btn = (event.target as HTMLElement | null)?.closest?.<HTMLButtonElement>('.unit-btn');
  const next = btn?.dataset.unit as TokenUnitMode | undefined;
  if (!next || next === monitorUnitMode) return;
  monitorUnitMode = next;
  persistMonitorUnitMode(next);
  get('monitor-unit')?.querySelectorAll<HTMLButtonElement>('.unit-btn').forEach(item => {
    item.setAttribute('aria-pressed', String(item.dataset.unit === next));
  });
  renderTelemetry();
});
get('monitor-range')?.addEventListener?.('click', (event: Event) => {
  const btn = (event.target as HTMLElement | null)?.closest?.<HTMLButtonElement>('.range-btn');
  const next = btn?.dataset.window as '24h' | '7d' | '30d' | undefined;
  if (!next || next === monitorWindow) return;
  monitorWindow = next;
  get('monitor-range')?.querySelectorAll<HTMLButtonElement>('.range-btn').forEach(item => {
    item.setAttribute('aria-pressed', String(item.dataset.window === next));
  });
  void loadTelemetry(false);
});
get('chart-mode-toggle')?.addEventListener?.('click', (event: Event) => {
  const btn = (event.target as HTMLElement | null)?.closest?.<HTMLButtonElement>('.chart-mode-btn');
  const next = btn?.dataset.chartMode as 'context' | 'speed' | undefined;
  if (!next || next === monitorChartMode) return;
  monitorChartMode = next;
  if (telemetryData?.activeSession) renderSparkline(telemetryData.activeSession);
});
get('monitor-refresh')?.addEventListener?.('click', () => {
  void loadTelemetry(true);
});
get<HTMLSelectElement>('monitor-session-select')?.addEventListener?.('change', (event: Event) => {
  const value = (event.target as HTMLSelectElement).value;
  if (!value) return;
  inspectedSessionId = value;
  void loadTelemetry(false);
});

async function start() {
  try {
    await app.connect();
    setTheme(app.getHostContext() ?? {});
    data = await call<Dashboard>('app_get_dashboard');
    renderDashboard();
    // Lazy-load monitor only if already active on the monitor tab (avoids blocking startup scan!)
    const monitorPanel = get('monitor');
    if (isMonitorEnabled() && monitorPanel && !monitorPanel.hidden) void loadTelemetry(false);
  } catch (error) {
    setCopy(get('connection'), msg('startupFailed'));
    notice(() => errorText(error instanceof ToolError ? error.details : undefined, 'hostUnavailable'), true);
  }
}

window.addEventListener('focus', checkWriteConnection);
document.addEventListener('visibilitychange', checkWriteConnection);
void start();
