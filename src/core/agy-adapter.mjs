import { constants, createReadStream, readFileSync, statSync } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { PluginError, assertConversationId, isLoopbackHost } from './store.mjs';
import { analyzeHumanInput, isChildConversation } from './conversation-input.mjs';

export { extractHumanMessageText, isControlOnlyMessage } from './conversation-input.mjs';

const run = promisify(execFile);
const routes = [
  'product.v1.ConversationService',
  'jetski.product.v1.ConversationService',
  'ConversationService',
];
const bridgeAgeMs = 7 * 24 * 60 * 60_000;
const bridgeIssues = {
  LS_ENV_MISSING: 'Set ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN, or run node bin/agy-title-cli.mjs --cache-ls in an active Antigravity session.',
  LS_BRIDGE_EXPIRED: 'The cached language-server bridge has expired. Refresh it from the active Antigravity session.',
  LS_AUTH_FAILED: 'The language server rejected the current CSRF credential. Refresh it from the active Antigravity session.',
  LS_UNREACHABLE: 'The Antigravity language server could not be reached. Recheck the endpoint and session.',
};
export const isBridgeIssue = code => Object.hasOwn(bridgeIssues, code);
const bridgeIssue = code => new PluginError(code, bridgeIssues[code]);

function normalizeAddress(address) {
  try {
    const value = String(address).trim();
    const url = new URL(value.includes('://') ? value : `http://${value}`);
    const local = isLoopbackHost(url.hostname);
    if (!(url.protocol === 'https:' || (local && url.protocol === 'http:'))
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    return url;
  } catch {
    throw new PluginError('LS_ADDRESS_INVALID', 'Use a language-server origin with HTTPS or loopback HTTP.');
  }
}

function normalizeConversation(raw, fallbackId) {
  const value = raw?.conversation ?? raw;
  if (!value || typeof value !== 'object') throw new PluginError('LS_RESPONSE_INVALID', 'The language server returned an invalid conversation.');
  const id = assertConversationId(value.id ?? value.conversationId ?? fallbackId);
  const annotations = value.annotations ?? {};
  const nativeTitle = value.state?.summary ?? value.summary ?? value.title ?? '';
  const annotationTitle = typeof annotations.title === 'string' ? annotations.title : '';
  return {
    conversationId: id,
    title: annotationTitle || nativeTitle,
    annotationTitle,
    nativeTitle,
    annotations,
    updatedAt: value.state?.updateTime ?? value.metadata?.updateTime ?? value.updatedAt ?? '',
    parentConversationId: value.metadata?.parentConversationId || value.metadata?.parent_conversation_id
      || value.parentConversationId || value.parent_conversation_id || '',
    nested: isChildConversation(value),
  };
}

export function localDataRoot(env = process.env, dir = env.PLUGIN_DATA) {
  const cli = dir?.split(/[\\/]/).some(part => (process.platform === 'win32' ? part.toLowerCase() : part) === 'antigravity-cli');
  if (env.AGY_SESSION_TITLE_LOCAL_ROOT) return env.AGY_SESSION_TITLE_LOCAL_ROOT;
  if (env.ANTIGRAVITY_APP_DATA_DIR && isAbsolute(env.ANTIGRAVITY_APP_DATA_DIR)) return env.ANTIGRAVITY_APP_DATA_DIR;
  return join(homedir(), '.gemini', cli ? 'antigravity-cli' : 'antigravity');
}

export function normalizeMessageWhitespace(text = '') {
  return text.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
}

const humanSources = new Set(['USER', 'USER_EXPLICIT']);
export async function readUserMessages(transcriptPath, { firstOnly = false, keepOriginal = false, signal } = {}) {
  if (!transcriptPath) return { messages: [], turns: 0 };
  const usesHome = transcriptPath.startsWith('~/') || (process.platform === 'win32' && transcriptPath.startsWith('~\\'));
  const path = usesHome ? join(homedir(), transcriptPath.slice(2)) : transcriptPath;
  if (!isAbsolute(path)) return { messages: [], turns: 0 };

  const messages = [];
  let turns = 0;
  let firstCreatedAt;
  let lastInputWasControl = false;
  try {
    // A missing transcript is expected for some new, remote, and archived conversations.
    if (!(await stat(path)).isFile()) return { messages, turns };
    signal?.throwIfAborted();
    const lines = createInterface({ input: createReadStream(path, { signal }), crlfDelay: Infinity });
    for await (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || !(row.type === 'USER_INPUT' || row.role === 'user' || row.message?.role === 'user')) continue;
      const source = row.source ?? row.metadata?.source ?? row.message?.source;
      if (isChildConversation(row) || isChildConversation(row.message)
        || (source != null && !humanSources.has(source))) continue;
      const content = row.content ?? row.text ?? row.message?.content;
      const value = Array.isArray(content)
        ? content.filter(part => ['text', 'input_text'].includes(part?.type)).map(part => part.text).filter(Boolean).join('\n')
        : content;
      const { text: clean, controlOnly } = analyzeHumanInput(value);
      if (!clean) {
        if (controlOnly) lastInputWasControl = true;
        continue;
      }
      lastInputWasControl = false;
      if (turns === 0 && typeof row.created_at === 'string' && Number.isFinite(Date.parse(row.created_at))) {
        firstCreatedAt = row.created_at;
      }
      turns += 1;
      if (messages.length === 8) messages.splice(1, 1);
      // Model prompts perform their own extraction. Keep the original input there
      // so a slash-prefixed task subject is never parsed as a fresh command.
      messages.push(keepOriginal ? value : clean);
      if (firstOnly) break;
    }
    return { messages, turns, ...(firstCreatedAt && { firstCreatedAt }), ...(lastInputWasControl && { lastInputWasControl }) };
  } catch (error) {
    if (['ENOENT', 'EACCES', 'ENOTDIR', 'EPERM'].includes(error.code)) return { messages: [], turns: 0 };
    throw error;
  }
}

function annotationMeta(path) {
  try {
    if (statSync(path).size > 1024 ** 2) return { title: '', archived: false };
    const raw = readFileSync(path, 'utf8');
    const entry = raw.match(/(?:^|\s)title:\s*("(?:[^"\\]|\\.)*")/);
    const archived = /(?:^|\s)archived:\s*true(?:\s|$)/.test(raw);
    return { title: entry ? JSON.parse(entry[1]) : '', archived };
  } catch {
    return { title: '', archived: false };
  }
}

const indexFailure = {
  missing: 'The local conversation_summaries.db index is missing.',
  permission_denied: 'The plugin cannot read the local conversation index with its current permissions.',
  incompatible: 'The local conversation index is not a compatible SQLite conversation database.',
  unreadable: 'The local conversation index could not be read. Check that Antigravity can open it and that SQLite is available.',
};
const failedIndex = indexStatus => ({ rows: [], indexStatus, indexError: indexFailure[indexStatus] });

async function sqliteRows(dbPath, limit) {
  try {
    if (!(await stat(dbPath)).isFile()) return failedIndex('unreadable');
    if (process.platform !== 'win32') await access(dbPath, constants.R_OK);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return failedIndex('missing');
    if (['EACCES', 'EPERM'].includes(error.code)) return failedIndex('permission_denied');
    return failedIndex('unreadable');
  }
  try {
    const baseWhere = "(parent_conversation_id IS NULL OR parent_conversation_id = '')";
    const tableInfo = 'PRAGMA table_info(conversation_summaries)';
    const selectRows = (columns, rowLimit) => {
      const names = new Set(columns.map(column => column.name));
      if (!['conversation_id', 'title', 'last_modified_time', 'parent_conversation_id'].every(name => names.has(name))) {
        throw new PluginError('INDEX_SCHEMA_INCOMPATIBLE');
      }
      const where = names.has('source')
        ? `${baseWhere} AND (source IS NULL OR source != 'CORTEX_TRAJECTORY_SOURCE_CLI')`
        : baseWhere;
      return `SELECT conversation_id, title, last_modified_time, parent_conversation_id FROM conversation_summaries WHERE ${where} ORDER BY last_modified_time DESC LIMIT ${rowLimit}`;
    };
    let sqlite;
    try { sqlite = await import('node:sqlite'); } catch (error) {
      if (!['ERR_UNKNOWN_BUILTIN_MODULE', 'ERR_MODULE_NOT_FOUND'].includes(error.code)) throw error;
    }
    if (sqlite) {
      const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      try {
        return { rows: db.prepare(selectRows(db.prepare(tableInfo).all(), '?')).all(limit), indexStatus: 'ok' };
      } finally { db.close(); }
    }
    const readSqlite = async sql => {
      const { stdout } = await run('sqlite3', ['-readonly', '-json', dbPath, sql],
        { timeout: 1200, maxBuffer: 1024 ** 2, windowsHide: true });
      return JSON.parse(stdout || '[]');
    };
    return { rows: await readSqlite(selectRows(await readSqlite(tableInfo), limit)), indexStatus: 'ok' };
  } catch (error) {
    const sqliteCode = error.errcode & 0xff;
    if (['EACCES', 'EPERM'].includes(error.code) || [3, 23].includes(sqliteCode) || /permission denied/i.test(error.stderr ?? '')) {
      return failedIndex('permission_denied');
    }
    if (error.code === 'INDEX_SCHEMA_INCOMPATIBLE' || [11, 26].includes(sqliteCode)
      || /not a database|database disk image is malformed|no such (?:table|column)/i.test(error.stderr ?? '')) {
      return failedIndex('incompatible');
    }
    return failedIndex('unreadable');
  }
}

export function createAgyAdapter({ store, env = process.env, fetchImpl = fetch, localRoot = localDataRoot(env), bridgeLockTimeoutMs } = {}) {
  let healthyRoute;
  let routeOrigin;

  async function credentials(useCache = true) {
    const address = env.ANTIGRAVITY_LS_ADDRESS;
    const token = env.ANTIGRAVITY_CSRF_TOKEN;
    if (address && token) return { url: normalizeAddress(address), token };
    const cached = useCache ? store?.readBridge() : undefined;
    if (typeof cached?.token === 'string' && cached.token && typeof cached.address === 'string'
      && Number.isFinite(cached.checkedAt) && cached.checkedAt <= Date.now() && Date.now() - cached.checkedAt < bridgeAgeMs) {
      return { url: normalizeAddress(cached.address), token: cached.token, cached };
    }
    if (cached) {
      try { await store.removeBridge(cached, 'LS_BRIDGE_EXPIRED', { lockTimeoutMs: bridgeLockTimeoutMs }); }
      catch { /* Preserve the connection error. */ }
      throw bridgeIssue('LS_BRIDGE_EXPIRED');
    }
    const lastFailure = useCache && store?.readBridgeIssue();
    throw bridgeIssue(isBridgeIssue(lastFailure) ? lastFailure : 'LS_ENV_MISSING');
  }

  async function request(method, input, auth, route, signal) {
    try {
      return await requestRaw(method, input, auth, route, signal);
    } catch (error) {
      if (auth.cached && (error.code === 'LS_AUTH_FAILED' || error.connectionRefused)) {
        try { await store.removeBridge(auth.cached, error.code, { lockTimeoutMs: bridgeLockTimeoutMs }); }
        catch { /* Preserve the original connection error. */ }
      }
      throw error;
    }
  }

  async function requestRaw(method, input, auth, route, signal = AbortSignal.timeout(4500)) {
    let response;
    try {
      response = await fetchImpl(new URL(`/${route}/${method}`, auth.url), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': auth.token,
        },
        body: JSON.stringify(input),
        redirect: 'error',
        signal,
      });
    } catch (failure) {
      const error = bridgeIssue('LS_UNREACHABLE');
      const cause = failure?.cause ?? failure;
      const attempts = Array.isArray(cause?.errors) && cause.errors.length ? cause.errors : [cause];
      error.connectionRefused = !signal.aborted && attempts.every(attempt => attempt?.code === 'ECONNREFUSED');
      throw error;
    }
    if ([401, 403].includes(response.status)) {
      throw bridgeIssue('LS_AUTH_FAILED');
    }
    if (!response.ok) {
      const error = new PluginError('LS_HTTP_ERROR', `${method} returned HTTP ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    if (response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel();
      const error = new PluginError('LS_RESPONSE_INVALID', `${method} returned an HTML route fallback.`);
      error.status = 404;
      throw error;
    }
    try {
      return await response.json();
    } catch {
      throw new PluginError('LS_RESPONSE_INVALID', `${method} did not return JSON.`);
    }
  }

  async function listPage(auth, pageSize = 50, pageToken, signal) {
    if (routeOrigin !== auth.url.origin) {
      healthyRoute = undefined;
      routeOrigin = auth.url.origin;
    }
    const candidates = [...new Set([healthyRoute, ...routes].filter(Boolean))];
    let lastError;
    for (const route of candidates) {
      try {
        const response = await request('ListConversations', { pageSize, ...(pageToken && { pageToken }) }, auth, route, signal);
        const rows = response?.conversations;
        if (!Array.isArray(rows) && !(response && typeof response === 'object'
          && !Array.isArray(response) && Object.keys(response).every(key => key === 'nextPageToken'))) {
          throw new PluginError('LS_RESPONSE_INVALID', 'ListConversations did not return a conversation list.');
        }
        healthyRoute = route;
        return { rows: rows ?? [], nextPageToken: response.nextPageToken };
      } catch (error) {
        lastError = error;
        if (![404, 501].includes(error.status)) throw error;
      }
    }
    throw lastError;
  }

  async function call(method, input, signal) {
    const auth = await credentials();
    if (!healthyRoute || routeOrigin !== auth.url.origin) await listPage(auth, 1, undefined, signal);
    return request(method, input, auth, healthyRoute, signal);
  }

  async function listConversations(limit = 50) {
    const auth = await credentials();
    const rows = [];
    let next;
    do {
      const page = await listPage(auth, Math.min(50, limit - rows.length), next);
      rows.push(...page.rows);
      if (next === page.nextPageToken) break;
      next = page.nextPageToken;
    } while (next && rows.length < limit);
    return rows.slice(0, limit).map(row => normalizeConversation(row));
  }

  async function getConversation(id, { signal } = {}) {
    assertConversationId(id);
    const result = normalizeConversation(await call('GetConversation', { conversationId: id }, signal), id);
    if (result.conversationId !== id) throw new PluginError('LS_RESPONSE_INVALID', 'The server returned a different conversation.');
    return result;
  }

  async function updateConversation(conversation, annotationTitle) {
    const id = assertConversationId(conversation.conversationId);
    const result = await call('UpdateConversation', {
      conversationId: id,
      annotations: { ...conversation.annotations, title: annotationTitle },
    });
    const row = result?.conversation ?? result;
    const updated = row?.annotations?.title === annotationTitle
      ? normalizeConversation(row, id)
      : await getConversation(id);
    if (updated.conversationId !== id || updated.annotationTitle !== annotationTitle) {
      throw new PluginError('LS_WRITE_UNVERIFIED', 'The requested title could not be verified on the language server.');
    }
    return updated;
  }

  function transcriptFor(id) {
    return join(localRoot, 'brain', assertConversationId(id), '.system_generated', 'logs', 'transcript.jsonl');
  }

  async function localConversations(limit = 50, { includeArchived = false, withDiagnostics = false } = {}) {
    const fetchLimit = includeArchived ? limit : Math.min(500, Math.max(limit * 4, 100));
    const { rows, ...diagnostics } = await sqliteRows(join(localRoot, 'conversation_summaries.db'), fetchLimit);
    const conversations = rows.flatMap(row => {
      let id;
      try { id = assertConversationId(row.conversation_id); } catch { return []; }
      const meta = annotationMeta(join(localRoot, 'annotations', `${id}.pbtxt`));
      if (!includeArchived && meta.archived) return [];
      return [{
        conversationId: id, annotationTitle: meta.title, nativeTitle: row.title || '',
        title: meta.title || row.title || '',
        updatedAt: row.last_modified_time, parentConversationId: row.parent_conversation_id,
      }];
    }).slice(0, limit);
    return withDiagnostics ? { conversations, ...diagnostics } : conversations;
  }

  return {
    listConversations, getConversation, updateConversation, localConversations, transcriptFor,
    async probeBridge() {
      const auth = await credentials();
      if (isLoopbackHost(auth.url.hostname)) await listPage(auth, 1, undefined, AbortSignal.timeout(750));
    },
    async cacheBridge() {
      const auth = await credentials(false);
      await listPage(auth, 1);
      await store.saveBridge({ address: auth.url.origin, token: auth.token, checkedAt: Date.now() });
      return { connected: true, expiresInSeconds: bridgeAgeMs / 1000 };
    },
  };
}
