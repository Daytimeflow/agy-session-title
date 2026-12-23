import {
  closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

export class PluginError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function errorDetails(error) {
  return error instanceof PluginError
    ? { code: error.code, message: error.message }
    : { code: 'INTERNAL_ERROR', message: 'Unexpected error. Check the plugin data directory and try again.' };
}

export const API_PROVIDER_KINDS = Object.freeze(['openai-compatible', 'anthropic-messages', 'google-gemini']);
export const isApiProviderKind = kind => API_PROVIDER_KINDS.includes(kind);
export const isLoopbackHost = hostname => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname);

export const providerSchema = z.strictObject({
  kind: z.enum([...API_PROVIDER_KINDS, 'agy-cli', 'codex-cli', 'dsh-cli']),
  baseUrl: z.string().max(2048).optional(),
  model: z.string().trim().max(200).optional(),
  effort: z.string().trim().max(32).optional(),
  apiKeyEnv: z.string().regex(/^(?:[A-Za-z_][A-Za-z0-9_]*|)$/).optional(),
});

export const settingsPatch = z.strictObject({
  enabled: z.boolean(),
  mode: z.enum(['zero-config', 'background']),
  autoTitle: z.boolean(),
  dynamicRetitle: z.boolean(),
  dynamicHistoryRetitle: z.boolean(),
  lockUserEditedTitle: z.boolean(),
  monitorEnabled: z.boolean(),
  locale: z.enum(['auto', 'zh', 'en']),
  maxBytes: z.number().int().min(24).max(80),
  backgroundProvider: providerSchema.nullable(),
}).partial();

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  mode: 'zero-config',
  autoTitle: true,
  dynamicRetitle: false,
  dynamicHistoryRetitle: false,
  lockUserEditedTitle: true,
  monitorEnabled: true,
  locale: 'auto',
  maxBytes: 80,
  backgroundProvider: null,
});

export function dataDirectory(env = process.env, cli = false) {
  return env.PLUGIN_DATA || join(homedir(), '.gemini', cli ? 'antigravity-cli' : 'antigravity', 'plugin_data', 'agy-session-title');
}

export function parseSettingsPatch(input) {
  const result = settingsPatch.safeParse(input);
  if (!result.success) {
    const field = result.error.issues[0].path.join('.') || 'settings';
    throw new PluginError('INVALID_SETTINGS', `Invalid field: ${field}`);
  }
  const url = result.data.backgroundProvider?.baseUrl;
  if (url) {
    // Keep authenticated requests on HTTPS or on a local development endpoint.
    try {
      const endpoint = new URL(url);
      if (!(endpoint.protocol === 'https:' || (isLoopbackHost(endpoint.hostname) && endpoint.protocol === 'http:'))
        || endpoint.username || endpoint.password || /[?#]/.test(endpoint.href)) throw new Error();
    } catch {
      throw new PluginError('INVALID_SETTINGS', 'The provider base URL must use HTTPS or loopback HTTP and contain no credentials, query or fragment.');
    }
  }
  return result.data;
}

export function assertConversationId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)
    || Object.hasOwn(Object.prototype, id)) {
    throw new PluginError('CONVERSATION_ID_REQUIRED', 'Pass the active conversation ID or run the CLI where ANTIGRAVITY_CONVERSATION_ID is available.');
  }
  return id;
}

function readJson(path, fallback, privateFile = false) {
  try {
    if (privateFile) {
      const info = lstatSync(path);
      if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o777) !== 0o600)) {
        throw new PluginError('PRIVATE_FILE_PERMISSIONS', 'Use a regular file for plugin credentials and set its permissions to 0600 on macOS/Linux.');
      }
    }
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    if (error instanceof PluginError) throw error;
    throw new PluginError('DATA_READ_FAILED', 'Unable to read plugin data. Check file permissions and JSON syntax.');
  }
}

const renameWait = new Int32Array(new SharedArrayBuffer(4));

function writeJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    for (const backoff of [0, 5, 10, 20, 40]) {
      if (backoff) Atomics.wait(renameWait, 0, 0, backoff);
      try {
        renameSync(temporary, path);
        return;
      } catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || backoff === 40) throw error;
      }
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}

function removeAbandonedLock(path) {
  try {
    const cleanup = `${path}.reap`;
    try {
      if (Date.now() - lstatSync(cleanup).mtimeMs > 5000) unlinkSync(cleanup);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const stat = lstatSync(path, { bigint: true });
    if (Date.now() - Number(stat.mtimeMs) < 2000) return;
    const pid = Number(readFileSync(path, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1) return;
    // Node reports a missing Windows or POSIX process as ESRCH. Access denied is ambiguous.
    try {
      process.kill(pid, 0);
      return;
    } catch (error) {
      if (error.code !== 'ESRCH') return;
    }
    // Serialize stale removal so a second waiter cannot remove a replacement lock.
    const fd = openSync(cleanup, 'wx', 0o600);
    try {
      const current = lstatSync(path, { bigint: true });
      if (current.ino === stat.ino && current.dev === stat.dev
        && current.mtimeNs === stat.mtimeNs && current.birthtimeNs === stat.birthtimeNs) unlinkSync(path);
    } finally {
      closeSync(fd);
      unlinkSync(cleanup);
    }
  } catch (error) {
    if (!['ENOENT', 'EEXIST'].includes(error.code)) throw error;
  }
}

export function endpointScope(baseUrl) {
  const { origin, pathname } = new URL(baseUrl);
  const path = pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages)$/, '').replace(/\/+$/, '');
  return { origin, path, endpoint: origin + path };
}

export function createStore(dir, env = process.env, { clock = Date.now, bridgeHintCooldownMs = 5 * 60_000 } = {}) {
  const path = name => join(dir, name);
  const secretPath = path('secrets.json');
  const bridgePath = path('ls_bridge.json');
  const bridgeHintPath = path('bridge-hint.json');

  async function withLock(task, lockName = 'write.lock', waitMs = 2500) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lock = path(lockName);
    const claim = path(`claim-${randomUUID()}.tmp`);
    const deadline = Date.now() + waitMs;
    let acquired = false;
    try {
      writeFileSync(claim, String(process.pid), { mode: 0o600, flag: 'wx' });
      while (!acquired) {
        try {
          linkSync(claim, lock);
          acquired = true;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          removeAbandonedLock(lock);
          if (waitMs === 0) return;
          if (Date.now() >= deadline) throw new PluginError('STORE_BUSY', 'Another title operation is writing. Refresh and try again.');
          await delay(25);
        }
      }
      return await task();
    } finally {
      if (acquired) rmSync(lock, { force: true });
      rmSync(claim, { force: true });
    }
  }
  const withWrite = task => withLock(task);

  async function withHookLock(task, lockName, lockTimeoutMs) {
    try {
      return await withLock(task, lockName, lockTimeoutMs);
    } catch (error) {
      if (lockTimeoutMs === undefined || error.code !== 'STORE_BUSY') throw error;
      return false;
    }
  }

  function getSettings() {
    return { ...DEFAULT_SETTINGS, ...parseSettingsPatch(readJson(path('settings.json'), {})) };
  }

  function getApiKey(provider) {
    if (!isApiProviderKind(provider?.kind)) return undefined;
    const name = provider.apiKeyEnv;
    const reserved = /^(?:ANTIGRAVITY_|AGY_SESSION_TITLE_|PLUGIN_)/i;
    const environmentKey = name && !reserved.test(name) && Object.hasOwn(env, name) ? env[name] : undefined;
    if (environmentKey) return environmentKey;
    const saved = readJson(secretPath, {}, true);
    if (!saved.apiKey || !provider.baseUrl) return undefined;
    const { origin, path, endpoint } = endpointScope(provider.baseUrl);
    const matches = Object.hasOwn(saved, 'endpoint')
      ? saved.endpoint === endpoint
      : saved.origin === origin && (path === '' || path === '/v1');
    return matches ? saved.apiKey : undefined;
  }

  function settingsView(settings = getSettings()) {
    return { ...settings, hasApiKey: Boolean(getApiKey(settings.backgroundProvider)) };
  }

  async function updateSettings(patch, apiKey) {
    return withWrite(() => {
      const settings = { ...getSettings(), ...parseSettingsPatch(patch) };
      if (apiKey !== undefined) {
        if (typeof apiKey !== 'string' || /[\r\n]/.test(apiKey) || apiKey.length > 16384) {
          throw new PluginError('INVALID_API_KEY', 'Use a single-line API key.');
        }
        if (apiKey) {
          const provider = settings.backgroundProvider;
          if (!isApiProviderKind(provider?.kind) || !provider.baseUrl) {
            throw new PluginError('PROVIDER_UNCONFIGURED', 'Set an API base URL before storing a key.');
          }
          const { origin, endpoint } = endpointScope(provider.baseUrl);
          writeJson(secretPath, { apiKey, origin, endpoint });
        } else if (existsSync(secretPath)) {
          unlinkSync(secretPath);
        }
      }
      writeJson(path('settings.json'), settings);
      return settingsView(settings);
    });
  }

  function getState() {
    const state = readJson(path('state.json'), { conversations: {}, backups: [] });
    if (!state || typeof state.conversations !== 'object' || !state.conversations || !Array.isArray(state.backups)) {
      throw new PluginError('DATA_READ_FAILED', 'Unexpected state.json structure.');
    }
    return state;
  }

  function getTrackingSince(state = getState()) {
    if (typeof state.trackingSince === 'string' && Number.isFinite(Date.parse(state.trackingSince))) {
      return state.trackingSince;
    }
    let earliest = Infinity;
    for (const record of Object.values(state.conversations)) {
      if (record?.historical || typeof record?.updatedAt !== 'string') continue;
      const timestamp = Date.parse(record.updatedAt);
      if (Number.isFinite(timestamp)) earliest = Math.min(earliest, timestamp);
    }
    return Number.isFinite(earliest) ? new Date(earliest).toISOString() : undefined;
  }

  function saveState(state) {
    const trackingSince = state.trackingSince || (getTrackingSince(state) ?? new Date().toISOString());
    writeJson(path('state.json'), { ...state, trackingSince });
  }

  const getWorkerStatus = () => readJson(path('worker-status.json'), null);

  function saveWorkerStatus({ updated, code, source, conversationId, message, updatedAt }) {
    return withWrite(() => {
      const entry = { updated, code, ...(source && { source }),
        ...(conversationId !== undefined && { conversationId }), ...(message && { message }), updatedAt };
      const previous = getWorkerStatus();
      const history = Array.isArray(previous?.recent) ? previous.recent : previous ? [previous] : [];
      const recent = [entry, ...history.slice(0, 19).map(({ recent, ...status }) => status)];
      writeJson(path('worker-status.json'), { ...entry, recent });
    });
  }

  return {
    withWrite, getSettings, settingsView, updateSettings, getApiKey, getState, getTrackingSince,
    withTitleLock: (id, task) => withLock(task, `title-${assertConversationId(id)}.lock`),
    withBatchLock: task => withLock(task, 'batch.lock'),
    // Stop can retry after a PreInvocation attempt finishes without racing its model call or write.
    withBackgroundLock: (id, firstOnly, task) => withLock(task, `background-${assertConversationId(id)}.lock`, firstOnly ? 0 : 50_000),
    claimFirstTitleAttempt: (id, { lockTimeoutMs = 0 } = {}) => withHookLock(() => {
      assertConversationId(id);
      const filename = path('first-title-attempts.json');
      const timestamp = clock();
      const attempts = Object.fromEntries(Object.entries(readJson(filename, {}))
        .filter(([, at]) => Number.isFinite(at) && at <= timestamp && timestamp - at < 60_000));
      if (Object.hasOwn(attempts, id)) return false;
      writeJson(filename, { ...attempts, [id]: timestamp });
      return true;
    }, 'first-title-attempts.lock', lockTimeoutMs),
    getWorkerStatus, saveWorkerStatus, saveState,
    readBridge: () => readJson(bridgePath, undefined, true),
    readBridgeIssue: () => {
      try { return readJson(bridgeHintPath, {}, true).lastFailure; } catch { return undefined; }
    },
    saveBridge: value => withLock(() => {
      writeJson(bridgePath, value);
      try {
        const { lastFailure, ...hint } = readJson(bridgeHintPath, {}, true);
        if (lastFailure) writeJson(bridgeHintPath, hint);
      } catch { /* Hint bookkeeping must not interrupt a verified renewal. */ }
    }, 'bridge.lock'),
    removeBridge: (value, code, { lockTimeoutMs } = {}) => withHookLock(() => {
      const current = readJson(bridgePath, undefined, true);
      if (current && current.address === value.address && current.token === value.token && current.checkedAt === value.checkedAt) {
        unlinkSync(bridgePath);
        if (code) writeJson(bridgeHintPath, { ...readJson(bridgeHintPath, {}, true), lastFailure: code });
      }
    }, 'bridge.lock', lockTimeoutMs),
    claimBridgeHint: (conversationId, { lockTimeoutMs } = {}) => withHookLock(() => {
      // Another hook or a terminal command may have repaired the bridge during probing.
      if (readJson(bridgePath, undefined, true)) return false;
      const hint = readJson(bridgeHintPath, {}, true);
      const now = clock();
      const inCooldown = (at, duration) => Number.isFinite(at) && at <= now && now - at < duration;
      const previous = hint.conversationHints ?? Object.fromEntries(
        (Array.isArray(hint.conversationIds) ? hint.conversationIds : []).map(id => [id, hint.hintedAt]),
      );
      const conversationHints = Object.fromEntries(
        Object.entries(previous).filter(([, at]) => inCooldown(at, bridgeHintCooldownMs)),
      );
      if (Object.hasOwn(conversationHints, conversationId) || inCooldown(hint.hintedAt, 45_000)) return false;
      writeJson(bridgeHintPath, { ...(hint.lastFailure && { lastFailure: hint.lastFailure }),
        conversationHints: { ...conversationHints, [conversationId]: now }, hintedAt: now });
      return true;
    }, 'bridge.lock', lockTimeoutMs),
  };
}

export function recordFor(state, id) {
  return Object.hasOwn(state.conversations, id) ? state.conversations[id] : undefined;
}

export function observeTitle(record, conversation, settings) {
  const title = conversation.title;
  if (!record) return undefined;
  const annotation = conversation.annotationTitle;
  // The host can populate annotations.title before the plugin has ever named the session.
  const changed = record.generatedTitle && annotation
    && annotation !== record.generatedTitle && annotation !== record.acknowledgedTitle;
  const detected = Boolean(changed && settings.lockUserEditedTitle);
  return { ...record, lastSeenTitle: title, lockedByUser: Boolean(record?.lockedByUser || detected) };
}

export function automaticPolicy({ settings, record, formatted, turns, reason, mode, activeSession = false }) {
  if (record?.lockedByUser) return 'LOCKED';
  if (!settings.enabled) return 'DISABLED';
  if (settings.mode !== mode) return 'WRONG_MODE';
  if (turns === 0) return 'TRANSCRIPT_UNAVAILABLE';
  if (reason === 'history') return settings.dynamicHistoryRetitle ? undefined : 'HISTORY_DISABLED';
  if (record?.generatedTitle || formatted) {
    if (record?.historical) return settings.dynamicHistoryRetitle || settings.dynamicRetitle ? undefined : 'HISTORY_DISABLED';
    if (!record?.generatedTitle && !activeSession && turns !== 1) {
      return settings.dynamicHistoryRetitle ? undefined : 'HISTORY_DISABLED';
    }
    return settings.dynamicRetitle ? undefined : 'DYNAMIC_DISABLED';
  }
  if (record?.source !== 'restore' && !record?.historical
    && (turns === 1 || record?.autoTitlePending || activeSession)) {
    return settings.autoTitle ? undefined : 'AUTO_TITLE_DISABLED';
  }
  if (!settings.dynamicHistoryRetitle) return 'HISTORY_DISABLED';
}
