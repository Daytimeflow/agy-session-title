import { createReadStream, readFileSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { PluginError, assertConversationId } from './store.mjs';

const run = promisify(execFile);
const routes = [
  'product.v1.ConversationService',
  'jetski.product.v1.ConversationService',
  'ConversationService',
];
const bridgeAgeMs = 12 * 60 * 60_000;
const missing = () => new PluginError('LS_ENV_MISSING',
  'Set ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN, or use agy-title-cli.mjs from run_command with the plugin data directory. Use --cache-ls there to enable a short-lived bridge.');

function normalizeAddress(address) {
  try {
    const value = String(address).trim();
    const url = new URL(value.includes('://') ? value : `http://${value}`);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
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
    parentConversationId: value.metadata?.parentConversationId ?? value.parentConversationId ?? '',
  };
}

export function localDataRoot(env = process.env, dir = env.PLUGIN_DATA) {
  const cli = dir?.split(/[\\/]/).includes('antigravity-cli');
  if (env.AGY_SESSION_TITLE_LOCAL_ROOT) return env.AGY_SESSION_TITLE_LOCAL_ROOT;
  if (env.ANTIGRAVITY_APP_DATA_DIR && isAbsolute(env.ANTIGRAVITY_APP_DATA_DIR)) return env.ANTIGRAVITY_APP_DATA_DIR;
  return join(homedir(), '.gemini', cli ? 'antigravity-cli' : 'antigravity');
}

export function extractHumanMessageText(raw) {
  if (typeof raw !== 'string') return '';
  const requests = [...raw.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi)];
  const text = requests.length ? requests.map(match => match[1]).join('\n') : raw;
  return text.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?USER_REQUEST\s*>/gi, '').trim();
}

export function normalizeMessageWhitespace(text = '') {
  return text.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
}

export function isControlOnlyMessage(raw) {
  const text = extractHumanMessageText(raw);
  return !text
    || /^\/(?:compact|clear|reset|new|help|status|cost|context|history|model|undo|exit|quit)(?:\s|$)/i.test(text)
    || /^\/[A-Za-z0-9_.:-]+(?:\s+\/[A-Za-z0-9_.:-]+)*$/.test(text);
}

export async function readUserMessages(transcriptPath, { firstOnly = false, signal } = {}) {
  if (!transcriptPath) return { messages: [], turns: 0 };
  const path = transcriptPath.startsWith('~/') ? join(homedir(), transcriptPath.slice(2)) : transcriptPath;
  if (!isAbsolute(path)) return { messages: [], turns: 0 };

  const messages = [];
  let turns = 0;
  let firstCreatedAt;
  try {
    // A missing transcript is expected for some new, remote, and archived conversations.
    if (!(await stat(path)).isFile()) return { messages, turns };
    signal?.throwIfAborted();
    const lines = createInterface({ input: createReadStream(path, { signal }), crlfDelay: Infinity });
    for await (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || !(row.type === 'USER_INPUT' || row.role === 'user' || row.message?.role === 'user')) continue;
      const content = row.content ?? row.text ?? row.message?.content;
      const value = Array.isArray(content)
        ? content.filter(part => ['text', 'input_text'].includes(part?.type)).map(part => part.text).filter(Boolean).join('\n')
        : content;
      const clean = extractHumanMessageText(value);
      if (!clean || isControlOnlyMessage(clean)) continue;
      if (turns === 0 && typeof row.created_at === 'string' && Number.isFinite(Date.parse(row.created_at))) {
        firstCreatedAt = row.created_at;
      }
      turns += 1;
      if (messages.length === 8) messages.splice(1, 1);
      messages.push(clean);
      if (firstOnly) break;
    }
    return { messages, turns, ...(firstCreatedAt && { firstCreatedAt }) };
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

async function sqliteRows(dbPath, limit) {
  try {
    if (!statSync(dbPath).isFile()) return [];
    const baseWhere = "(parent_conversation_id IS NULL OR parent_conversation_id = '')";
    const tableInfo = 'PRAGMA table_info(conversation_summaries)';
    const selectRows = (columns, rowLimit) => {
      const where = columns.some(column => column.name === 'source')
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
        return db.prepare(selectRows(db.prepare(tableInfo).all(), '?')).all(limit);
      } finally { db.close(); }
    }
    const readSqlite = async sql => {
      const { stdout } = await run('sqlite3', ['-readonly', '-json', dbPath, sql],
        { timeout: 1200, maxBuffer: 1024 ** 2 });
      return JSON.parse(stdout || '[]');
    };
    return await readSqlite(selectRows(await readSqlite(tableInfo), limit));
  } catch {
    return [];
  }
}

export function createAgyAdapter({ store, env = process.env, fetchImpl = fetch, localRoot = localDataRoot(env) } = {}) {
  let healthyRoute;
  let routeOrigin;

  async function credentials(useCache = true) {
    const address = env.ANTIGRAVITY_LS_ADDRESS;
    const token = env.ANTIGRAVITY_CSRF_TOKEN;
    if (address && token) return { url: normalizeAddress(address), token };
    const cached = useCache ? store?.readBridge() : undefined;
    if (typeof cached?.token === 'string' && cached.token && typeof cached.address === 'string'
      && cached.checkedAt <= Date.now() && Date.now() - cached.checkedAt < bridgeAgeMs) {
      return { url: normalizeAddress(cached.address), token: cached.token, cached };
    }
    if (cached) {
      try { await store.removeBridge(cached); } catch { /* Preserve the missing-credentials error. */ }
    }
    throw missing();
  }

  async function request(method, input, auth, route) {
    try {
      return await requestRaw(method, input, auth, route);
    } catch (error) {
      if (auth.cached && ['LS_AUTH_FAILED', 'LS_UNREACHABLE'].includes(error.code)) {
        try { await store.removeBridge(auth.cached); } catch { /* Preserve the original connection error. */ }
      }
      throw error;
    }
  }

  async function requestRaw(method, input, auth, route) {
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
        signal: AbortSignal.timeout(4500),
      });
    } catch {
      throw new PluginError('LS_UNREACHABLE', 'The Antigravity language server could not be reached. Recheck the endpoint and session.');
    }
    if ([401, 403].includes(response.status)) {
      throw new PluginError('LS_AUTH_FAILED', 'The language server rejected the current CSRF credential. Refresh it from the active Antigravity session.');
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

  async function listPage(auth, pageSize = 50, pageToken) {
    if (routeOrigin !== auth.url.origin) {
      healthyRoute = undefined;
      routeOrigin = auth.url.origin;
    }
    const candidates = [...new Set([healthyRoute, ...routes].filter(Boolean))];
    let lastError;
    for (const route of candidates) {
      try {
        const response = await request('ListConversations', { pageSize, ...(pageToken && { pageToken }) }, auth, route);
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

  async function call(method, input) {
    const auth = await credentials();
    if (!healthyRoute || routeOrigin !== auth.url.origin) await listPage(auth, 1);
    return request(method, input, auth, healthyRoute);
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

  async function getConversation(id) {
    assertConversationId(id);
    const result = normalizeConversation(await call('GetConversation', { conversationId: id }), id);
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

  async function localConversations(limit = 50, { includeArchived = false } = {}) {
    const fetchLimit = includeArchived ? limit : Math.min(500, Math.max(limit * 4, 100));
    const rows = await sqliteRows(join(localRoot, 'conversation_summaries.db'), fetchLimit);
    return rows.flatMap(row => {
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
  }

  return {
    listConversations, getConversation, updateConversation, localConversations, transcriptFor,
    async cacheBridge() {
      const auth = await credentials(false);
      await listPage(auth, 1);
      await store.saveBridge({ address: auth.url.origin, token: auth.token, checkedAt: Date.now() });
      return { connected: true, expiresInSeconds: bridgeAgeMs / 1000 };
    },
  };
}
