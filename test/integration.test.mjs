import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { access, chmod, copyFile, mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { execHost, minimalEnv, mockCli, nodePath, spawnHost, windows } from './platform-fixtures.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createAgyAdapter, readUserMessages } from '../src/core/agy-adapter.mjs';
import { createStore } from '../src/core/store.mjs';
import { createTitleService } from '../src/core/title-service.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const manifest = JSON.parse(await readFile(join(root, 'mcp_config.json'), 'utf8')).mcpServers.title;
const bundledMcp = (dir, env) => new StdioClientTransport({
  command: manifest.command, args: manifest.args.map(arg => arg.replace('${PLUGIN_ROOT}', root).replace('${PLUGIN_DATA}', dir)),
  env: { ...minimalEnv, ...env }, stderr: 'pipe',
});
async function assertPrivateFile(file) {
  if (windows) await access(file);
  else assert.equal((await stat(file)).mode & 0o777, 0o600);
}
const fixtureCsrf = ['mock', 'token'].join('-');

async function fixture(t, context = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'agy-integration-'));
  const local = join(dir, 'local');
  const stateDir = join(dir, context.stateName ?? 'state');
  const rows = new Map([
    ['session-a', { id: 'session-a', state: { summary: 'Original cache title' }, annotations: { pinned: true, tags: ['work'] } }],
    ['session-b', { id: 'session-b', state: { summary: 'Original docs title' }, annotations: {} }],
  ]);
  const updates = [];
  const proxy = createServer(async (req, res) => {
    const send = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.method === 'GET' && context.listModels) return context.listModels(req, res, send);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url === '/v1/chat/completions') {
      context.modelRequests?.push(body);
      context.modelHeaders?.push(req.headers);
      await context.beforeModel?.(body);
      if (context.modelDelay) await delay(context.modelDelay(body));
      if (context.modelStatus) return send(context.modelStatus, { error: 'private upstream details' });
      return send(200, { choices: [{ message: { content: context.model?.(body) } }] });
    }
    const expectedRoute = context.legacyRoute ? 'jetski.product.v1' : 'product.v1';
    if (!req.url.startsWith(`/${expectedRoute}.ConversationService/`)) {
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Host fallback</title>');
    }
    if (req.headers['x-antigravity-csrf-token'] !== 'mock-token'
      || req.headers['connect-protocol-version'] !== '1'
      || req.headers['content-type'] !== 'application/json') return send(context.authStatus ?? 403, {});
    const method = req.url.split('/').at(-1);
    const row = rows.get(body.conversationId);
    if (method === 'ListConversations') {
      await context.beforeList?.();
      return send(200, { conversations: [...rows.values()].slice(0, body.pageSize) });
    }
    if (!row) return send(404, {});
    if (method === 'GetConversation') {
      await context.beforeGet?.(body);
      return send(200, row);
    }
    if (method === 'UpdateConversation') {
      await context.beforeUpdate?.(body);
      if (context.reject?.(body)) return send(502, {});
      updates.push(body);
      row.annotations = body.annotations;
      if (context.loseResponse?.(body)) return req.socket.destroy();
      return send(200, row);
    }
    return send(404, {});
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => proxy.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const env = {
    ANTIGRAVITY_LS_ADDRESS: `http://127.0.0.1:${proxy.address().port}`,
    ANTIGRAVITY_CSRF_TOKEN: fixtureCsrf,
    ANTIGRAVITY_CONVERSATION_ID: 'session-a',
    AGY_SESSION_TITLE_LOCAL_ROOT: local,
  };
  const store = createStore(stateDir, env);
  const adapter = createAgyAdapter({ store, env, localRoot: local });
  const service = createTitleService({ store, adapter, env });
  async function transcript(id, messages) {
    const file = adapter.transcriptFor(id);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, messages.map(content => ({ type: 'USER_INPUT', source: 'USER', content })).map(JSON.stringify).join('\n') + '\n');
    return file;
  }
  await transcript('session-a', ['Fix the cache invalidation']);
  await transcript('session-b', ['Write an API pagination guide', 'Add an example of cursor pagination']);
  return { dir, stateDir, rows, updates, env, store, service, adapter, transcript };
}

test('bundled MCP stdio launcher exposes panel resources and performs a locked, recoverable batch', async t => {
  const f = await fixture(t);
  const launch = bundledMcp(f.stateDir, f.env);
  const client = new Client({ name: 'session-title-test', version: '0.1.0' });
  t.after(() => client.close());
  await client.connect(launch);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 15);
  const open = tools.find(tool => tool.name === 'open_session_title_panel');
  assert.deepEqual(open._meta['com.google.antigravity/ui'].entrypoints.map(entry => entry.type), ['aux_pane', 'global']);
  assert.deepEqual(tools.find(tool => tool.name === 'app_apply_retitles')._meta.ui.visibility, ['app']);
  assert.deepEqual(tools.find(tool => tool.name === 'app_restore_previous_title')._meta.ui.visibility, ['app']);
  assert.deepEqual(tools.find(tool => tool.name === 'app_test_provider')._meta.ui.visibility, ['app']);
  assert.deepEqual(tools.find(tool => tool.name === 'app_refresh_models')._meta.ui.visibility, ['app']);
  assert.deepEqual(tools.find(tool => tool.name === 'app_fetch_provider_models')._meta.ui.visibility, ['app']);
  assert.deepEqual(tools.find(tool => tool.name === 'app_get_connection_status')._meta.ui.visibility, ['app']);
  assert.deepEqual(tools.find(tool => tool.name === 'app_get_telemetry')._meta.ui.visibility, ['app']);
  assert.deepEqual(tools.find(tool => tool.name === 'set_session_title')._meta.ui.visibility, ['model', 'app']);
  const uri = open._meta.ui.resourceUri;
  const asset = (await client.readResource({ uri })).contents[0];
  assert.equal(asset.mimeType, 'text/html;profile=mcp-app');
  assert.ok(Buffer.byteLength(asset.text) < 10 * 1024 ** 2);
  assert.match(asset.text, /default-src 'none'/);

  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  assert.equal((await call('open_session_title_panel')).structuredContent.opened, true);
  assert.equal((await call('get_title_status')).structuredContent.ls.connected, true);
  const set = await call('set_session_title', { type: 'fix', theme: 'Cache invalidation' });
  assert.deepEqual(set.structuredContent, {
    updated: true, conversationId: 'session-a', title: '🐛 Fix｜Cache invalidation', source: 'llm', locked: false,
  });
  assert.deepEqual(f.updates[0].annotations, { pinned: true, tags: ['work'], title: '🐛 Fix｜Cache invalidation' });

  f.rows.get('session-a').annotations.title = 'My hand-written title';
  assert.equal((await call('get_title_status')).structuredContent.locked, true);
  assert.equal((await call('set_session_title', { type: 'fix', theme: 'Cache TTL', force: true })).structuredContent.reason, 'LOCKED');
  assert.equal((await call('app_toggle_lock', { conversationId: 'session-a', locked: false })).structuredContent.locked, false);
  assert.equal((await call('get_title_status')).structuredContent.locked, false);
  await call('app_toggle_lock', { conversationId: 'session-a', locked: true });

  assert.equal(f.store.getSettings().dynamicHistoryRetitle, false);
  const preview = (await call('app_preview_history')).structuredContent;
  assert.equal(preview.items.length, 1);
  assert.equal(preview.items[0].source, 'heuristic');
  assert.equal(preview.items[0].conversationId, 'session-b');
  assert.deepEqual(preview.candidateIds, ['session-b']);
  const byId = (await call('app_preview_history', { conversationIds: ['session-b'], offset: 45, limit: 1 })).structuredContent;
  assert.deepEqual(byId.items.map(row => row.conversationId), ['session-b']);
  assert.match(preview.items[0].suggestedTitle, /^📝 Docs｜/);
  const page = (await call('app_preview_history', { offset: 1, limit: 1 })).structuredContent;
  assert.equal(page.offset, 1);
  assert.equal(page.limit, 1);
  assert.equal(page.totalCandidates, 1);
  assert.equal(page.hasMore, false);
  assert.equal(page.items.length, 0);
  const proposed = { conversationId: 'session-b', title: '📝 Docs｜Cursor pagination', expectedTitle: 'Original docs title' };
  const apply = (await call('app_apply_retitles', { items: [proposed] })).structuredContent;
  assert.equal(apply.results[0].updated, true);
  assert.equal(f.store.getState().backups[0].items[0].previousTitle, 'Original docs title');
  assert.equal(f.rows.get('session-b').annotations.title, proposed.title);
  const undo = (await call('app_rollback_batch')).structuredContent;
  assert.equal(undo.results[0].title, 'Original docs title');
  assert.equal(f.rows.get('session-b').annotations.title, '');
  assert.equal(f.store.getState().conversations['session-b'], undefined);
  assert.equal((await call('app_get_dashboard')).structuredContent.lastBatch, null);
  await call('app_apply_retitles', { items: [proposed] });
  const singleUndo = await call('app_restore_previous_title', { conversationId: 'session-b', expectedTitle: proposed.title });
  assert.deepEqual(singleUndo.structuredContent, {
    restored: true, conversationId: 'session-b', title: 'Original docs title', previousTitle: null,
  });
  assert.equal(f.rows.get('session-b').annotations.title, '');
});

test('dashboard skips model probing and app refresh probes the local CLI each time', async t => {
  const f = await fixture(t);
  const bin = join(f.dir, 'bin');
  await mkdir(bin);
  const log = join(f.dir, 'probes');
  await mockCli(bin, 'agy', String.raw`appendFileSync(process.env.PROBE_LOG, 'probe\n'); console.log('local-model\tLocal Model');`);
  const client = new Client({ name: 'model-refresh-test', version: '0.1.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist/server.mjs'), `--data-dir=${f.stateDir}`],
    env: { ...f.env, PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: f.dir, PROBE_LOG: log }, stderr: 'pipe' });
  t.after(() => client.close());
  await client.connect(transport);
  const call = name => client.callTool({ name, arguments: {} });
  const dashboard = (await call('app_get_dashboard')).structuredContent;
  assert.deepEqual(dashboard.providerCatalog.providers['agy-cli'].models.map(item => item.id), ['', 'flash_lite', 'flash', 'pro']);
  await assert.rejects(readFile(log), { code: 'ENOENT' });
  const refresh = (await call('app_refresh_models')).structuredContent;
  assert.ok(refresh.providerCatalog.providers['agy-cli'].models.some(item => item.id === 'local-model'));
  assert.ok(refresh.providerCatalog.providers['agy-cli'].models.some(item => item.id === 'flash_lite'));
  await call('app_refresh_models');
  assert.equal(await readFile(log, 'utf8'), 'probe\nprobe\n');
});

test('model selection UI uses aligned fields and one action row', async () => {
  const template = await readFile(join(root, 'ui/template.html'), 'utf8');
  const styles = await readFile(join(root, 'ui/src/styles.css'), 'utf8');
  assert.doesNotMatch(template, /<details|模型与档位选择已就绪/);
  assert.match(template, /Policy &amp; Switches[^]*History Cleanup/);
  assert.match(template, /class="provider-core"[\s\S]*name="kind"[\s\S]*name="modelChoice"[\s\S]*name="effort"/);
  assert.match(template, /class="actions provider-actions"[^]*id="test-provider"[^]*id="refresh-models"[^]*id="clear-key"/);
  assert.doesNotMatch(template.match(/class="provider-core"[^]*?<\/div>/)[0], /<small/);
  assert.match(styles, /@container \(width < 540px\)/);
});

test('MCP model test uses unsaved configuration and credentials, reports errors, and never exposes keys', async t => {
  const temporaryFixture = ['temporary', 'secret'].join('-');
  const savedFixture = ['saved', 'secret'].join('-');
  const emptyCredential = '';
  const modelRequests = [], modelHeaders = [];
  const f = await fixture(t, { modelRequests, modelHeaders, model: () => 'fix|登录缓存超时' });
  const client = new Client({ name: 'provider-test', version: '0.1.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/session-title-mcp.mjs'), `--data-dir=${f.stateDir}`],
    env: { ...f.env, PLUGIN_ROOT: root }, stderr: 'pipe' });
  t.after(() => client.close());
  await client.connect(transport);
  const call = (name, args) => client.callTool({ name, arguments: args });
  const provider = { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock', effort: 'high' };
  const tested = await call('app_test_provider', { provider, apiKey: temporaryFixture });
  assert.equal(modelRequests[0].reasoning_effort, 'high');
  const defaultEffort = await call('app_test_provider', { provider: { ...provider, effort: '' }, apiKey: temporaryFixture });
  assert.equal(defaultEffort.structuredContent.ok, true);
  assert.equal(Object.hasOwn(modelRequests[1], 'reasoning_effort'), false);
  assert.equal(tested.structuredContent.ok, true);
  assert.match(tested.structuredContent.title, /登录缓存超时/);
  assert.equal(modelHeaders[0].authorization, 'Bearer temporary-secret');
  assert.equal(f.store.getSettings().backgroundProvider, null);
  assert.deepEqual(f.store.getState().conversations, {});
  const saved = await call('app_update_settings', { settings: { backgroundProvider: provider }, apiKey: savedFixture });
  assert.equal(saved.structuredContent.hasApiKey, true);
  assert.equal(f.store.getApiKey(provider), 'saved-secret');
  await assertPrivateFile(join(f.stateDir, 'secrets.json'));
  const cleared = await call('app_update_settings', { settings: {}, apiKey: emptyCredential });
  assert.equal(cleared.structuredContent.hasApiKey, false);
  const invalid = await call('app_test_provider', { provider: { ...provider, baseUrl: 'http://example.com/v1' }, apiKey: temporaryFixture });
  assert.equal(invalid.structuredContent.ok, false);
  assert.equal(invalid.structuredContent.code, 'INVALID_SETTINGS');
  const unreachable = await call('app_test_provider', { provider: { ...provider, baseUrl: 'http://127.0.0.1:1/v1' }, apiKey: temporaryFixture });
  assert.equal(unreachable.structuredContent.ok, false);
  assert.equal(unreachable.structuredContent.code, 'PROVIDER_FAILED');
  for (const response of [tested, saved, cleared, invalid, unreachable]) {
    assert.doesNotMatch(JSON.stringify(response), /temporary-secret|saved-secret/);
  }
});

test('model test reports provider HTTP errors without exposing upstream content', async t => {
  const providerFixture = ['private', 'key'].join('-');
  const f = await fixture(t, { modelStatus: 401 });
  const response = await f.service.testProvider({ provider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' }, apiKey: providerFixture });
  assert.deepEqual({ ok: response.ok, code: response.code }, { ok: false, code: 'PROVIDER_HTTP_ERROR' });
  assert.equal(response.httpStatus, 401);
  assert.doesNotMatch(JSON.stringify(response), /private-key|private upstream/);
});

test('MCP fetches models with draft and stored keys without exposing credentials or following redirects', async t => {
  const draftFixture = ['draft', 'private', 'key'].join('-');
  const storedFixture = ['stored', 'private', 'key'].join('-');
  const draftFixtureWithNewline = draftFixture + '\n';
  const received = [];
  const f = await fixture(t, { listModels(req, res, send) {
    received.push({ url: req.url, key: req.headers['x-api-key'], version: req.headers['anthropic-version'] });
    if (req.url.startsWith('/redirect/')) return res.writeHead(302, { Location: '/should-not-be-called' }).end();
    if (req.url !== '/anthropic/v1/models?limit=1000') return send(404, { error: req.headers['x-api-key'] });
    return send(200, { data: [{ id: 'claude-fixture', display_name: 'Claude' }, { id: req.headers['x-api-key'] }] });
  } });
  const client = new Client({ name: 'api-model-list-test', version: '0.1.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/session-title-mcp.mjs'), `--data-dir=${f.stateDir}`],
    env: { ...f.env, PLUGIN_ROOT: root }, stderr: 'pipe' });
  let stderr = '';
  transport.stderr.on('data', chunk => { stderr += chunk; });
  t.after(() => client.close());
  await client.connect(transport);
  const call = (name, args) => client.callTool({ name, arguments: args });
  const origin = f.env.ANTIGRAVITY_LS_ADDRESS;
  const provider = { kind: 'anthropic-messages', baseUrl: origin + '/anthropic/v1/messages' };
  const list = args => call('app_fetch_provider_models', { provider, ...args });
  const draft = await list({ apiKey: draftFixture });
  assert.deepEqual(draft.structuredContent.models, [{ id: 'claude-fixture', label: 'Claude' }]);
  assert.equal(f.store.getSettings().backgroundProvider, null);
  const saved = await call('app_update_settings', { settings: { backgroundProvider: provider }, apiKey: storedFixture });
  const persisted = await list({});
  assert.deepEqual(persisted.structuredContent.models, draft.structuredContent.models);
  const other = await list({ provider: { ...provider, baseUrl: origin + '/other' } });
  const redirect = await list({ provider: { ...provider, baseUrl: origin + '/redirect' }, apiKey: draftFixture });
  const invalidKey = await list({ apiKey: draftFixtureWithNewline });
  const invalidUrl = await list({ provider: { ...provider, baseUrl: origin + '?key=draft-private-key' } });
  assert.equal(other.structuredContent.code, 'PROVIDER_HTTP_ERROR');
  assert.equal(redirect.structuredContent.code, 'PROVIDER_FAILED');
  assert.equal(invalidKey.structuredContent.code, 'INVALID_API_KEY');
  assert.equal(invalidUrl.structuredContent.code, 'INVALID_SETTINGS');
  assert.deepEqual(received, [
    { url: '/anthropic/v1/models?limit=1000', key: draftFixture, version: '2023-06-01' },
    { url: '/anthropic/v1/models?limit=1000', key: storedFixture, version: '2023-06-01' },
    { url: '/other/v1/models?limit=1000', key: undefined, version: '2023-06-01' },
    { url: '/redirect/v1/models?limit=1000', key: draftFixture, version: '2023-06-01' },
  ]);
  assert.doesNotMatch(JSON.stringify([draft, saved, persisted, other, redirect, invalidKey, invalidUrl, stderr]), /draft-private-key|stored-private-key/);
});

test('missing credentials report LS_ENV_MISSING, read offline history, and bridge to a legacy route', async t => {
  const f = await fixture(t, { legacyRoute: true });
  const local = f.env.AGY_SESSION_TITLE_LOCAL_ROOT;
  const db = new DatabaseSync(join(local, 'conversation_summaries.db'));
  db.exec(`CREATE TABLE conversation_summaries
    (conversation_id TEXT, title TEXT, last_modified_time TEXT, parent_conversation_id TEXT, source TEXT);
    INSERT INTO conversation_summaries VALUES ('session-a','SQLite title','2026-01-03','','');
    INSERT INTO conversation_summaries VALUES ('session-archived','Archived title','2026-01-02','','');
    INSERT INTO conversation_summaries VALUES ('session-child','Child title','2026-01-02','session-a','');
    INSERT INTO conversation_summaries VALUES ('session-cli','CLI title','2026-01-01','','CORTEX_TRAJECTORY_SOURCE_CLI');`);
  db.close();
  await mkdir(join(local, 'annotations'));
  await writeFile(join(local, 'annotations', 'session-a.pbtxt'), 'title: "Offline annotated title"\n');
  await writeFile(join(local, 'annotations', 'session-archived.pbtxt'), 'title:"Archived title"  archived:true  last_user_view_time:{seconds:1}\n');
  const env = { ANTIGRAVITY_CONVERSATION_ID: 'session-a' };
  const adapter = createAgyAdapter({ store: f.store, env, localRoot: local });
  const localList = await adapter.localConversations(50);
  assert.deepEqual(localList.map(row => row.conversationId), ['session-a']);
  const status = await createTitleService({ store: f.store, adapter, env }).getTitleStatus();
  assert.equal(status.ls.code, 'LS_ENV_MISSING');
  assert.equal(status.ls.indexStatus, 'ok');
  assert.equal(status.title, 'Offline annotated title');
  await assert.rejects(adapter.getConversation('session-a'), { code: 'LS_ENV_MISSING' });
  assert.deepEqual(await f.adapter.cacheBridge(), { connected: true, expiresInSeconds: 604800 });
  await assertPrivateFile(join(f.stateDir, 'ls_bridge.json'));
  assert.equal((await adapter.getConversation('session-a')).title, 'Original cache title');
});

test('offline history distinguishes a healthy empty index from missing, incompatible and unreadable indexes', async t => {
  const f = await fixture(t);
  const local = f.env.AGY_SESSION_TITLE_LOCAL_ROOT;
  const dbPath = join(local, 'conversation_summaries.db');
  const env = { ANTIGRAVITY_CONVERSATION_ID: 'session-a' };
  const adapter = createAgyAdapter({ store: f.store, env, localRoot: local });
  const service = createTitleService({ store: f.store, adapter, env });
  async function check(expected) {
    const dashboard = await service.dashboard();
    assert.deepEqual(dashboard.conversations, []);
    assert.equal(dashboard.ls.code, 'LS_ENV_MISSING');
    assert.equal(dashboard.ls.indexStatus, expected);
    assert.equal(Boolean(dashboard.ls.indexError), expected !== 'ok');
    assert.equal((await service.getTitleStatus()).ls.indexStatus, expected);
    assert.equal((await service.previewHistory()).ls.indexStatus, expected);
    assert.equal((await service.previewHistory({ conversationIds: ['session-a'] })).ls.indexStatus, expected);
    assert.deepEqual(await adapter.localConversations(), []);
  }
  await check('missing');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, last_modified_time TEXT, parent_conversation_id TEXT)');
  db.close();
  await check('ok');
  if (!windows && process.getuid() !== 0) {
    await chmod(dbPath, 0);
    await check('permission_denied');
    await chmod(dbPath, 0o600);
  }
  const incompatible = new DatabaseSync(dbPath);
  incompatible.exec('ALTER TABLE conversation_summaries DROP COLUMN parent_conversation_id');
  incompatible.close();
  await check('incompatible');
  await writeFile(dbPath, 'not a SQLite database');
  await check('incompatible');
  await rm(dbPath);
  await mkdir(dbPath);
  await check('unreadable');
});

test('cached bridge lasts seven days and failed cached credentials are removed without deleting newer credentials', async t => {
  const renewedCsrf = ['new', 'token'].join('-');
  const f = await fixture(t);
  const bridge = { address: f.env.ANTIGRAVITY_LS_ADDRESS, token: fixtureCsrf, checkedAt: Date.now() - 6 * 24 * 60 * 60_000 };
  await f.store.saveBridge(bridge);
  const adapter = createAgyAdapter({ store: f.store, env: {}, localRoot: f.env.AGY_SESSION_TITLE_LOCAL_ROOT });
  assert.equal((await adapter.listConversations(1)).length, 1);
  await f.store.saveBridge({ ...bridge, checkedAt: Date.now() - 7 * 24 * 60 * 60_000 });
  await assert.rejects(adapter.listConversations(1), { code: 'LS_BRIDGE_EXPIRED' });
  assert.equal(f.store.readBridge(), undefined);
  await assert.rejects(adapter.listConversations(1), { code: 'LS_BRIDGE_EXPIRED' });
  for (const [fetchImpl, code] of [
    [async () => new Response('{}', { status: 401 }), 'LS_AUTH_FAILED'],
    [async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); }, 'LS_UNREACHABLE'],
  ]) {
    await f.store.saveBridge({ ...bridge, checkedAt: Date.now() });
    const failing = createAgyAdapter({ store: f.store, env: {}, fetchImpl });
    await assert.rejects(failing.listConversations(1), { code });
    assert.equal(f.store.readBridge(), undefined);
    await assert.rejects(adapter.listConversations(1), { code });
  }
  await f.store.saveBridge(bridge);
  const fresh = { ...bridge, token: renewedCsrf, checkedAt: Date.now() };
  const racing = createAgyAdapter({ store: f.store, env: {}, fetchImpl: async () => {
    await f.store.saveBridge(fresh);
    return new Response('{}', { status: 401 });
  } });
  await assert.rejects(racing.listConversations(1), { code: 'LS_AUTH_FAILED' });
  assert.deepEqual(f.store.readBridge(), fresh);
  const environmental = createAgyAdapter({ store: f.store, env: f.env, fetchImpl: async () => new Response('{}', { status: 401 }) });
  await assert.rejects(environmental.listConversations(1), { code: 'LS_AUTH_FAILED' });
  assert.deepEqual(f.store.readBridge(), fresh);
});

test('transport errors without a definite refusal retain the cached bridge', async t => {
  const f = await fixture(t);
  const bridge = { address: f.env.ANTIGRAVITY_LS_ADDRESS, token: fixtureCsrf, checkedAt: Date.now() };
  await f.store.saveBridge(bridge);
  for (const cause of [
    { code: 'ECONNRESET' },
    { code: 'ETIMEDOUT' },
    new AggregateError([{ code: 'ECONNREFUSED' }, { code: 'ETIMEDOUT' }]),
  ]) {
    const adapter = createAgyAdapter({ store: f.store, env: {}, fetchImpl: async () => {
      throw new TypeError('fetch failed', { cause });
    } });
    await assert.rejects(adapter.listConversations(1), { code: 'LS_UNREACHABLE' });
    assert.deepEqual(f.store.readBridge(), bridge);
  }
});

const preEvent = { conversationId: 'session-a', invocationNum: 1, hookEventName: 'PreInvocation' };
const registeredHooks = JSON.parse(await readFile(join(root, 'hooks.json'), 'utf8'))['Session Title'];
const registeredPre = registeredHooks.PreInvocation[0];

function runPre(f, event = preEvent, env = {}, cwd = root) {
  const result = execHost(registeredPre.command, {
    cwd, timeout: registeredPre.timeout * 1000, env: {
      ...minimalEnv, PLUGIN_DATA: f.stateDir, AGY_SESSION_TITLE_HOOK: '', ...env,
    },
  });
  result.child.stdin.end(JSON.stringify(event));
  return result;
}

function runStop(f, event) {
  const result = execHost(registeredHooks.Stop[0].command, {
    cwd: root, timeout: 4000, env: { ...minimalEnv, ...f.env,
      PLUGIN_DATA: f.stateDir, PLUGIN_ROOT: root, AGY_SESSION_TITLE_HOOK: '' },
  });
  result.child.stdin.end(JSON.stringify(event));
  return result;
}

async function waitUntil(predicate, label) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await predicate()) return;
    await delay(35);
  }
  assert.fail(label);
}

function hintCommand(stdout) {
  const result = JSON.parse(stdout);
  assert.equal(result.terminationBehavior, '');
  assert.equal(result.injectSteps.length, 1);
  const message = result.injectSteps[0].systemMessage.systemMessage;
  assert.match(message, /^\[agy-session-title auto-bridge\]/);
  const command = message.split('\n')[1];
  assert.match(command, /^node .*agy-title-cli\.mjs.* --cache-ls --data-dir /);
  assert.doesNotMatch(stdout, /mock-token|invalid-token/);
  return command;
}

test('registered PreInvocation repairs a missing bridge for the running MCP and background DSH worker', async t => {
  const emptyCredential = '';
  const f = await fixture(t, { stateName: "state's directory", legacyRoute: true });
  await f.store.updateSettings({ mode: 'background', backgroundProvider: { kind: 'dsh-cli' } });
  const plugin = join(f.dir, "plugin's directory");
  await symlink(root, plugin, windows ? 'junction' : 'dir');
  const env = { ...minimalEnv, PLUGIN_DATA: f.stateDir, AGY_SESSION_TITLE_LOCAL_ROOT: f.env.AGY_SESSION_TITLE_LOCAL_ROOT,
    ANTIGRAVITY_LS_ADDRESS: '', ANTIGRAVITY_CSRF_TOKEN: emptyCredential, PATH: [f.dir, nodePath].join(delimiter) };
  await mockCli(f.dir, 'dsh', `
    if (process.argv.slice(2).join(' ') !== '--profile headless --permission-mode read-only -'
      || process.env.AGY_SESSION_TITLE_HOOK !== '1' || process.env.ANTIGRAVITY_CSRF_TOKEN
      || !readFileSync(0, 'utf8').includes('User input:')) process.exit(1);
    console.log('fix|Bridge renewals');
  `);
  const worker = () => execute(process.execPath, [join(root, 'dist/worker.mjs'), '--input', JSON.stringify(preEvent)], { env });
  const client = new Client({ name: 'background-bridge-test', version: '0.1.0' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/session-title-mcp.mjs')], env }));
  const status = async () => (await client.callTool({ name: 'app_get_connection_status', arguments: {} })).structuredContent;
  await assert.rejects(worker(), { code: 1 });
  assert.equal(f.store.getWorkerStatus().code, 'LS_ENV_MISSING');
  assert.equal((await status()).code, 'LS_ENV_MISSING');

  const hint = await runPre(f, { ...preEvent, invocationNum: 2 }, { PLUGIN_ROOT: plugin }, plugin);
  assert.equal(hint.stderr, '');
  const command = hintCommand(hint.stdout);
  for (const name of ['plugin', 'state']) {
    const segment = windows ? name + "'s directory" : name + "'\\''s directory";
    assert.ok(command.includes(segment), command);
  }
  const { stdout } = await execHost(command, { env: { ...env, ...f.env } });
  assert.deepEqual(JSON.parse(stdout), { connected: true, expiresInSeconds: 604800 });
  assert.deepEqual(await status(), { connected: true });
  const started = performance.now();
  assert.equal((await runPre(f, preEvent, env)).stdout, '{}\n');
  t.diagnostic(`Registered PreInvocation with a live legacy bridge: ${(performance.now() - started).toFixed(1)} ms`);
  await waitUntil(() => f.store.getWorkerStatus()?.code === 'UPDATED', 'PreInvocation did not name the session after bridge recovery');
  assert.equal(f.store.getWorkerStatus().code, 'UPDATED');
  assert.equal(f.store.getWorkerStatus().source, 'llm');
  assert.equal(f.rows.get('session-a').annotations.title, '🐛 Fix｜Bridge renewals');

  const hintPath = join(f.stateDir, 'bridge-hint.json');
  const recorded = JSON.parse(await readFile(hintPath));
  assert.equal(recorded.lastFailure, undefined);
  await f.store.removeBridge(f.store.readBridge());
  assert.equal((await runPre(f, { ...preEvent, invocationNum: 3 })).stdout, '{}\n');
});

test('PreInvocation removes refused, rejected, and expired bridges and records a renewal hint', async t => {
  const dead = createServer();
  await new Promise(resolve => dead.listen(0, '127.0.0.1', resolve));
  const refused = `http://127.0.0.1:${dead.address().port}`;
  await new Promise(resolve => dead.close(resolve));
  for (const failure of ['refused', '401', '403', 'expired']) {
    const f = await fixture(t, { authStatus: failure === '401' ? 401 : 403 });
    await f.store.saveBridge({
      address: failure === 'refused' ? refused : f.env.ANTIGRAVITY_LS_ADDRESS,
      token: failure === '401' || failure === '403' ? 'invalid-token' : fixtureCsrf,
      checkedAt: Date.now() - (failure === 'expired' ? 7 * 24 * 60 * 60_000 : 0),
    });
    const response = await runPre(f);
    hintCommand(response.stdout);
    assert.match(response.stdout, new RegExp({
      refused: 'LS_UNREACHABLE', 401: 'LS_AUTH_FAILED', 403: 'LS_AUTH_FAILED', expired: 'LS_BRIDGE_EXPIRED',
    }[failure]));
    assert.equal(f.store.readBridge(), undefined, failure);
  }
});

test('registered PreInvocation skips busy cleanup, bridge hints and initial dispatch in under one second', async t => {
  for (const scenario of ['expired', 'rejected', 'hint', 'first-title']) {
    const f = await fixture(t);
    const firstTitle = scenario === 'first-title';
    const lockPath = join(f.stateDir, firstTitle ? 'first-title-attempts.lock' : 'bridge.lock');
    const cached = scenario === 'expired' || scenario === 'rejected';
    if (cached) {
      await f.store.saveBridge({ address: f.env.ANTIGRAVITY_LS_ADDRESS,
        token: scenario === 'rejected' ? ['rejected', 'credential'].join('-') : fixtureCsrf,
        checkedAt: Date.now() - (scenario === 'expired' ? 8 * 24 * 60 * 60_000 : 0) });
    }
    await f.store.updateSettings({ mode: firstTitle ? 'background' : 'zero-config' });
    await writeFile(lockPath, String(process.pid));
    const before = f.store.readBridge();
    const started = performance.now();
    const env = firstTitle ? f.env : {};
    assert.equal((await runPre(f, preEvent, env)).stdout, '{}\n', scenario);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1000, `${scenario} took ${elapsed.toFixed(1)} ms`);
    t.diagnostic(`Busy PreInvocation ${scenario}: ${elapsed.toFixed(1)} ms`);
    assert.deepEqual(f.store.readBridge(), before, scenario);
    await assert.rejects(stat(join(f.stateDir, 'bridge-hint.json')), { code: 'ENOENT' });
    await assert.rejects(stat(join(f.stateDir, 'first-title-attempts.json')), { code: 'ENOENT' });
    await rm(lockPath);
    if (firstTitle) {
      assert.equal((await runPre(f, preEvent, env)).stdout, '{}\n');
      await waitUntil(() => f.store.getWorkerStatus()?.updated, 'first-title dispatch could not recover after lock release');
    } else {
      hintCommand((await runPre(f)).stdout);
    }
  }
});

test('a registered PreInvocation timeout retains the bridge for the next successful probe', async t => {
  let stalled = true;
  let probes = 0;
  const f = await fixture(t, { beforeList: async () => {
    probes += 1;
    if (stalled) await delay(1200);
  } });
  const bridge = { address: f.env.ANTIGRAVITY_LS_ADDRESS, token: fixtureCsrf, checkedAt: Date.now() };
  await f.store.saveBridge(bridge);
  assert.equal((await runPre(f)).stdout, '{}\n');
  assert.equal(probes, 1);
  assert.deepEqual(f.store.readBridge(), bridge);
  await assert.rejects(stat(join(f.stateDir, 'bridge-hint.json')), { code: 'ENOENT' });
  stalled = false;
  assert.equal((await runPre(f)).stdout, '{}\n');
  assert.equal(probes, 2);
  assert.deepEqual(f.store.readBridge(), bridge);
});

test('PreInvocation deduplicates concurrent hints and retries the same conversation after its cooldown', async t => {
  const f = await fixture(t);
  const another = { ...preEvent, conversationId: 'session-b' };
  const responses = await Promise.all([runPre(f), runPre(f, another)]);
  const [hinted] = responses.filter(result => result.stdout !== '{}\n');
  assert.equal(responses.filter(result => result.stdout === '{}\n').length, 1);
  hintCommand(hinted.stdout);
  const hintPath = join(f.stateDir, 'bridge-hint.json');
  const hint = JSON.parse(await readFile(hintPath));
  await assertPrivateFile(hintPath);
  const [id] = Object.keys(hint.conversationHints);
  const repeated = { ...preEvent, conversationId: id, invocationNum: 10 };
  const different = id === preEvent.conversationId ? another : preEvent;
  assert.equal((await runPre(f, different)).stdout, '{}\n');
  await writeFile(hintPath, JSON.stringify({ ...hint, hintedAt: Date.now() - 45_000 }));
  assert.equal((await runPre(f, repeated)).stdout, '{}\n');
  await writeFile(hintPath, JSON.stringify({ ...hint, hintedAt: Date.now() - 5 * 60_000,
    conversationHints: { [id]: Date.now() - 5 * 60_000 } }));
  hintCommand((await runPre(f, repeated)).stdout);
  assert.equal((await runPre(f, repeated)).stdout, '{}\n');
});

test('PreInvocation returns an empty object when disabled, guarded, or already given host credentials', async t => {
  const f = await fixture(t);
  assert.equal((await runPre(f, preEvent, f.env)).stdout, '{}\n');
  assert.equal((await runPre(f, preEvent, { AGY_SESSION_TITLE_HOOK: '1' })).stdout, '{}\n');
  await f.store.updateSettings({ enabled: false });
  assert.equal((await runPre(f)).stdout, '{}\n');
  const direct = await execute(process.execPath, [join(root, 'dist/hook.mjs'), '--pre'], { env: { PLUGIN_DATA: f.stateDir } });
  assert.equal(direct.stdout, '{}\n');
  await assert.rejects(stat(join(f.stateDir, 'bridge-hint.json')), { code: 'ENOENT' });
});

test('registered hooks title a busy /goal once before Stop, then wait for idle to retitle', async t => {
  const modelRequests = [];
  const f = await fixture(t, { modelRequests, modelDelay: () => 650,
    model: body => body.messages[1].content.includes('deploy') ? 'release|Rollout checklist' : 'fix|Cache invalidation' });
  await f.store.updateSettings({ mode: 'background', dynamicRetitle: true,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const conversationId = 'session-a';
  const first = '/goal Fix cache invalidation';
  const transcriptPath = await f.transcript(conversationId, [first]);
  f.rows.get(conversationId).annotations.title = 'Fix cache invalid...';
  const input = { ...preEvent, transcriptPath, lastUserInput: first };
  const started = performance.now();
  assert.equal((await runPre(f, input, f.env)).stdout, '{}\n');
  t.diagnostic(`Registered first-title PreInvocation response: ${(performance.now() - started).toFixed(1)} ms`);
  assert.equal(f.updates.length, 0);
  await waitUntil(() => modelRequests.length === 1, 'PreInvocation did not call the background model without Stop');
  assert.equal((await runStop(f, { ...input, continuationActive: true, fullyIdle: false })).stdout, '{}\n');
  await waitUntil(() => f.store.getWorkerStatus()?.code === 'UPDATED', 'first title was never written');
  assert.equal(f.rows.get(conversationId).annotations.title, '🐛 Fix｜Cache invalidation');
  assert.equal(f.store.getState().conversations[conversationId].lockedByUser, false);
  assert.doesNotMatch(modelRequests[0].messages[1].content, /\/goal/);

  const second = '/plan Prepare a deploy checklist';
  await f.transcript(conversationId, [first, second]);
  const followUp = { ...input, lastUserInput: second };
  await waitUntil(() => f.store.readBridge(), 'the first Stop did not complete its bridge refresh');
  const firstBridgeCheck = f.store.readBridge().checkedAt;
  await Promise.all([runPre(f, followUp, f.env), runStop(f, { ...followUp, continuation_active: true, fullyIdle: false })]);
  await waitUntil(() => f.store.readBridge()?.checkedAt > firstBridgeCheck, 'busy Stop did not complete its bridge refresh');
  assert.equal(modelRequests.length, 1);
  assert.equal(f.updates.length, 1);
  const busyBridgeCheck = f.store.readBridge().checkedAt;
  assert.equal((await runStop(f, { ...followUp, fullyIdle: true })).stdout, '{}\n');
  await waitUntil(() => f.store.getWorkerStatus()?.recent.filter(entry => entry.code === 'UPDATED').length === 2,
    'idle Stop did not finish the retitle');
  await waitUntil(() => f.store.readBridge()?.checkedAt > busyBridgeCheck, 'idle Stop did not complete its bridge refresh');
  assert.equal(f.updates.length, 2);
  assert.equal(f.rows.get(conversationId).annotations.title, '🚀 Release｜Rollout checklist');
  assert.equal(modelRequests.length, 2);
  assert.doesNotMatch(modelRequests[1].messages[1].content, /\/plan|\/goal/);
});

test('PreInvocation accepts a host-written English first annotation while its model is running', async t => {
  const modelRequests = [];
  const modelRelease = Promise.withResolvers();
  const snapshots = [];
  const f = await fixture(t, { modelRequests, model: () => '研究｜酒店业主国籍',
    beforeModel: () => modelRelease.promise,
    beforeGet: ({ conversationId }) => {
      const row = f.rows.get(conversationId);
      snapshots.push({ summary: row.state.summary, annotationTitle: row.annotations.title });
    },
  });
  const conversationId = 'session-a';
  const prompt = '/antigravity-codex-commander 帮我深入研究一下这家酒店的业主国籍';
  const nativeTitle = 'Cabana Hotel Owner Nationality';
  const generatedTitle = '🔬 研究｜酒店业主国籍';
  const row = f.rows.get(conversationId);
  row.state.summary = prompt;
  row.annotations = { title: '', pinned: false, tags: ['initial'] };
  const transcriptPath = await f.transcript(conversationId, [prompt]);
  await f.store.updateSettings({ mode: 'background',
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  try {
    assert.equal((await runPre(f, { ...preEvent, transcriptPath, lastUserInput: prompt }, f.env)).stdout, '{}\n');
    await waitUntil(() => modelRequests.length === 1, 'the first-title model did not start');
    assert.deepEqual(snapshots, [{ summary: prompt, annotationTitle: '' }]);
    assert.equal(f.updates.length, 0);
    row.annotations = { title: nativeTitle, pinned: true, tags: ['host-updated'] };
  } finally {
    modelRelease.resolve();
  }
  await waitUntil(() => f.store.getWorkerStatus(), 'the first-title worker did not complete');
  assert.equal(f.store.getWorkerStatus().code, 'UPDATED');
  assert.deepEqual(snapshots, [{ summary: prompt, annotationTitle: '' }, { summary: prompt, annotationTitle: nativeTitle }]);
  assert.equal(f.updates.length, 1);
  assert.deepEqual(f.updates[0].annotations, { title: generatedTitle, pinned: true, tags: ['host-updated'] });
  const record = f.store.getState().conversations[conversationId];
  assert.equal(record.lockedByUser, false);
  assert.equal(record.originalTitle, nativeTitle);
  assert.equal(record.previousTitles.length, 1);
  assert.equal(record.previousTitles[0].title, nativeTitle);
  assert.equal(record.previousTitles[0].annotationTitle, nativeTitle);
  assert.equal((await f.service.restorePreviousTitle({ conversationId, expectedTitle: generatedTitle })).title, nativeTitle);
  assert.deepEqual(row.annotations, { title: nativeTitle, pinned: true, tags: ['host-updated'] });
});

test('busy Stop recovers immediately after an in-flight PreInvocation misses its transcript', async t => {
  const f = await fixture(t);
  await f.store.updateSettings({ mode: 'background' });
  const conversationId = 'session-a';
  const lastUserInput = '/goal Fix the cache invalidation';
  const input = { ...preEvent, lastUserInput, transcriptPath: join(f.dir, 'late.jsonl') };
  assert.equal((await runPre(f, input, f.env)).stdout, '{}\n');
  await waitUntil(() => stat(join(f.stateDir, `background-${conversationId}.lock`)).catch(() => false),
    'the first worker never began waiting on its transcript');
  const stop = { ...input, transcriptPath: f.adapter.transcriptFor(conversationId), fullyIdle: false, continuationActive: true };
  assert.equal((await runStop(f, stop)).stdout, '{}\n');
  await waitUntil(() => f.store.getWorkerStatus()?.updated, 'Stop could not recover within the PreInvocation cooldown');
  assert.equal(f.updates.length, 1);
  assert.equal(f.store.getWorkerStatus().recent.length, 1);
});

test('PreInvocation can retry a transient provider failure after its cooldown', async t => {
  let providerCalls = 0;
  const f = await fixture(t, { model: () => (++providerCalls === 1 ? 'unparseable' : 'docs|Imports') });
  await f.store.updateSettings({ mode: 'background',
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const lastUserInput = '/learn Thanks';
  const transcriptPath = await f.transcript('session-a', [lastUserInput]);
  const input = { ...preEvent, transcriptPath, lastUserInput };
  await runPre(f, input, f.env);
  await waitUntil(() => f.store.getWorkerStatus()?.code === 'PROVIDER_OUTPUT_INVALID', 'first provider failure is missing');
  assert.equal(f.updates.length, 0);
  await runPre(f, input, f.env);
  assert.equal(providerCalls, 1);
  await writeFile(join(f.stateDir, 'first-title-attempts.json'), JSON.stringify({ 'session-a': Date.now() - 60_001 }));
  await runPre(f, input, f.env);
  await waitUntil(() => f.store.getWorkerStatus()?.updated, 'PreInvocation did not retry after cooldown');
  assert.equal(providerCalls, 2);
  assert.equal(f.updates.length, 1);
});

test('a zero-config write wins when the mode changes while PreInvocation waits for its model', async t => {
  const modelRequests = [];
  const modelRelease = Promise.withResolvers();
  const f = await fixture(t, { modelRequests, model: () => 'fix|Background proposal', beforeModel: () => modelRelease.promise });
  await f.store.updateSettings({ mode: 'background', dynamicRetitle: true,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  try {
    await runPre(f, { ...preEvent, lastUserInput: '/goal Fix the cache invalidation' }, f.env);
    await waitUntil(() => modelRequests.length === 1, 'the background proposal did not start');
    await f.store.updateSettings({ mode: 'zero-config' });
    const result = await f.service.setSessionTitle({ conversationId: 'session-a', type: 'fix', theme: 'Cache invalidation' });
    assert.equal(result.updated, true);
  } finally {
    modelRelease.resolve();
  }
  await waitUntil(() => f.store.getWorkerStatus(), 'the background evaluation did not finish');
  assert.equal(f.store.getWorkerStatus().code, 'TITLE_CHANGED');
  assert.equal(f.rows.get('session-a').annotations.title, '🐛 Fix｜Cache invalidation');
  assert.equal(f.updates.length, 1);
  assert.equal(f.store.getState().conversations['session-a'].lockedByUser, false);
});

test('busy Stop can first format a resumed session with only dynamic history enabled', async t => {
  const f = await fixture(t, { model: body => body.messages[1].content.includes('migration') ? 'docs|Cursor migration' : 'docs|Cursor pagination' });
  await f.store.updateSettings({ mode: 'background', autoTitle: false, dynamicHistoryRetitle: true,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const conversationId = 'session-b';
  const messages = ['Write an API guide', '/plan Add an example of cursor pagination'];
  const transcriptPath = await f.transcript(conversationId, messages);
  const stop = { conversationId, transcriptPath, lastUserInput: messages.at(-1), fullyIdle: false, continuationActive: true };
  await runStop(f, stop);
  await waitUntil(() => f.store.getWorkerStatus()?.code === 'UPDATED', 'the busy historical session did not receive its first title');
  assert.equal(f.rows.get(conversationId).annotations.title, '📝 Docs｜Cursor pagination');
  assert.equal(f.store.getState().conversations[conversationId].historical, true);
  await f.transcript(conversationId, [...messages, '/goal Write the migration guide']);
  const result = await f.service.runBackground({ ...stop, lastUserInput: '/goal Write the migration guide' });
  assert.equal(result.reason, 'FIRST_TITLE_ONLY');
  assert.equal(f.updates.length, 1);
});

test('partial apply failures and later host edits are preserved during rollback', async t => {
  const f = await fixture(t, { reject: input => input.conversationId === 'session-b' });
  await f.store.updateSettings({ dynamicHistoryRetitle: true });
  const result = await f.service.applyRetitles({ items: [
    { conversationId: 'session-a', title: '🐛 Fix｜Cache expiry', expectedTitle: 'Original cache title' },
    { conversationId: 'session-b', title: '📝 Docs｜Cursor pagination' },
  ] });
  assert.equal(result.results[0].updated, true);
  assert.equal(result.results[1].code, 'LS_HTTP_ERROR');
  f.rows.get('session-a').annotations.title = 'A later edit';
  const undo = await f.service.rollbackBatch();
  assert.equal(undo.results[0].code, 'TITLE_CHANGED');
  assert.equal(undo.results[1].restored, true);
  assert.equal(f.rows.get('session-a').annotations.title, 'A later edit');
});

test('a write with a lost HTTP response can be undone from the prepared snapshot', async t => {
  const f = await fixture(t, { loseResponse: input => input.annotations.title === '🐛 Fix｜Cache expiry' });
  await f.store.updateSettings({ dynamicHistoryRetitle: true });
  const result = await f.service.applyRetitles({ items: [{ conversationId: 'session-a', title: '🐛 Fix｜Cache expiry' }] });
  assert.equal(result.results[0].code, 'LS_UNREACHABLE');
  assert.equal(f.store.getState().backups[0].items[0].status, 'pending');
  assert.equal(f.rows.get('session-a').annotations.title, '🐛 Fix｜Cache expiry');
  const undo = await f.service.rollbackBatch();
  assert.equal(undo.results[0].restored, true);
  assert.equal(f.rows.get('session-a').annotations.pinned, true);
  assert.equal(f.rows.get('session-a').annotations.title, '');
});

test('batch apply and rollback leave settings and other title writes available during network waits', { timeout: 8000 }, async t => {
  let entered = Promise.withResolvers();
  let release = Promise.withResolvers();
  const f = await fixture(t, { beforeUpdate: async body => {
    if (body.conversationId === 'session-a') {
      entered.resolve();
      await release.promise;
    }
  } });
  t.after(() => release.resolve());
  const apply = f.service.applyRetitles({ items: [{ conversationId: 'session-a', title: '🐛 Fix｜Cache expiry' }] });
  await entered.promise;
  try {
    assert.equal(f.store.getState().backups[0].items[0].status, 'pending');
    assert.equal((await f.store.updateSettings({ maxBytes: 75 })).maxBytes, 75);
    assert.equal((await f.service.setSessionTitle({ conversationId: 'session-b', type: 'docs', theme: 'Cursor guide', force: true })).updated, true);
  } finally { release.resolve(); }
  assert.equal((await apply).results[0].updated, true);
  assert.equal(f.store.getState().conversations['session-b'].generatedTitle, '📝 Docs｜Cursor guide');
  entered = Promise.withResolvers();
  release = Promise.withResolvers();
  const rollback = f.service.rollbackBatch();
  await entered.promise;
  try {
    assert.equal(f.store.getState().backups[0].items[0].restoring, true);
    assert.equal((await f.store.updateSettings({ maxBytes: 70 })).maxBytes, 70);
    assert.equal((await f.service.toggleLock({ conversationId: 'session-b', locked: false })).locked, false);
  } finally { release.resolve(); }
  assert.equal((await rollback).results[0].restored, true);
  assert.equal(f.store.getState().conversations['session-b'].lockedByUser, false);
});

test('background retries missing and stale transcripts and normalizes split input for historical retitles', async t => {
  const models = ['fix|Pagination defaults', 'docs|Cursor migration'];
  const f = await fixture(t, { model: () => models.shift() });
  await f.store.updateSettings({
    mode: 'background', dynamicHistoryRetitle: true, dynamicRetitle: false,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' },
  });
  const transcriptPath = f.adapter.transcriptFor('session-b');
  await rm(transcriptPath);
  const first = f.service.runBackground({
    conversationId: 'session-b', transcriptPath,
    lastUserInput: '<USER_REQUEST>Fix  pagination\r\ndefaults</USER_REQUEST><ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>',
  });
  await delay(80);
  const messages = ['Fix the old pagination', [{ type: 'text', text: 'Fix pagination' }, { type: 'input_text', text: 'defaults' }]];
  await f.transcript('session-b', messages);
  assert.equal((await first).title, '🐛 Fix｜Pagination defaults');
  assert.equal(f.store.getState().conversations['session-b'].historical, true);
  const second = f.service.runBackground({ conversationId: 'session-b', transcriptPath, lastUserInput: 'Document cursor migration' });
  await delay(340);
  await f.transcript('session-b', [...messages, 'Document cursor migration']);
  assert.equal((await second).title, '📝 Docs｜Cursor migration');
  const row = f.rows.get('session-b');
  row.annotations.title = row.state.summary;
  assert.equal((await f.service.getTitleStatus({ conversationId: 'session-b' })).locked, true);
});

test('background gives up with distinct results after bounded transcript retries', async t => {
  const f = await fixture(t);
  await f.store.updateSettings({ mode: 'background' });
  const started = performance.now();
  const [missing, stale] = await Promise.all([
    f.service.runBackground({ conversationId: 'session-b', transcriptPath: join(f.dir, 'missing.jsonl') }),
    f.service.runBackground({ conversationId: 'session-a', lastUserInput: 'Pending write' }),
  ]);
  assert.deepEqual([missing.reason, stale.reason], ['TRANSCRIPT_UNAVAILABLE', 'STALE_TRANSCRIPT']);
  assert.ok(performance.now() - started >= 1700 && performance.now() - started < 2000);
  assert.equal(f.updates.length, 0);
});

test('background skips /compact before reading the transcript or changing a historical title', async t => {
  const f = await fixture(t);
  await f.store.updateSettings({ mode: 'background', dynamicHistoryRetitle: true });
  const title = 'PC 3-Loop Hub v7.0 全量架构升级';
  f.rows.get('session-b').state.summary = title;
  const result = await f.service.runBackground({
    conversationId: 'session-b', transcriptPath: join(f.dir, 'missing.jsonl'),
    lastUserInput: '<USER_REQUEST>\n/compact \n</USER_REQUEST><ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>',
  });
  assert.equal(result.updated, false);
  assert.equal(result.reason, 'CONTROL_COMMAND');
  assert.deepEqual(f.updates, []);
  assert.equal((await f.adapter.getConversation('session-b')).title, title);
});

test('background aborts a modeled write and pins concurrent manual edits at first title and retitle', async t => {
  for (const tracked of [false, true]) {
    const modelStarted = Promise.withResolvers();
    const modelRelease = Promise.withResolvers();
    const f = await fixture(t, { model: () => 'docs|Cursor migration', beforeModel: async () => {
      modelStarted.resolve();
      await modelRelease.promise;
    } });
    const conversationId = 'session-a';
    const row = f.rows.get(conversationId);
    if (tracked) {
      assert.equal((await f.service.setSessionTitle({ conversationId, type: 'fix', theme: 'Cache invalidation' })).updated, true);
      await f.transcript(conversationId, ['Fix the cache invalidation', 'Document cursor migration']);
    } else {
      row.annotations.title = 'Existing native title';
    }
    await f.store.updateSettings({ mode: 'background', dynamicRetitle: true,
      backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
    const previousWrites = f.updates.length;
    const run = f.service.runBackground({ conversationId });
    try {
      await modelStarted.promise;
      row.annotations = { ...row.annotations, title: 'My manual title', tags: ['owner-edit'], pinned: false };
    } finally {
      modelRelease.resolve();
    }
    assert.deepEqual(await run, { updated: false, reason: 'LOCKED', title: 'My manual title', locked: true, providerError: undefined });
    assert.equal(f.updates.length, previousWrites);
    const record = f.store.getState().conversations[conversationId];
    assert.equal(record.lockedByUser, true);
    assert.equal(record.lastSeenTitle, 'My manual title');
    assert.equal(record.pending, undefined);
    assert.deepEqual(row.annotations, { title: 'My manual title', tags: ['owner-edit'], pinned: false });
    assert.equal((await f.service.runBackground({ conversationId })).reason, 'LOCKED');
    assert.equal(f.updates.length, previousWrites);
  }
});

test('first-title conflicts preserve formatted winners and honor the manual lock setting', async t => {
  for (const [before, after, lockUserEditedTitle] of [
    ['', '📝 Docs｜Competing title', true],
    ['Existing title', 'My manual title', false],
  ]) {
    let row;
    const f = await fixture(t, { model: () => 'fix|Cache invalidation', beforeModel: () => { row.annotations.title = after; } });
    row = f.rows.get('session-a');
    row.annotations.title = before;
    await f.store.updateSettings({ mode: 'background', lockUserEditedTitle,
      backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
    assert.equal((await f.service.runBackground({ conversationId: 'session-a' })).reason, 'TITLE_CHANGED');
    assert.equal(row.annotations.title, after);
    assert.equal(f.updates.length, 0);
    assert.equal(f.store.getState().conversations['session-a']?.lockedByUser, undefined);
  }
});

test('background refreshes live annotations under the state write lock before sending its title', async t => {
  const modelStarted = Promise.withResolvers();
  const modelRelease = Promise.withResolvers();
  const writeStarted = Promise.withResolvers();
  const writeRelease = Promise.withResolvers();
  const lockedReads = [];
  const f = await fixture(t, { model: () => 'fix|Cache invalidation', beforeModel: async () => {
    modelStarted.resolve();
    await modelRelease.promise;
  }, beforeGet: async () => {
    lockedReads.push(await stat(join(f.stateDir, 'write.lock')).then(() => true, () => false));
  } });
  await f.store.updateSettings({ mode: 'background',
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const conversationId = 'session-a';
  const run = f.service.runBackground({ conversationId });
  await modelStarted.promise;
  const blocker = f.store.withWrite(async () => {
    writeStarted.resolve();
    await writeRelease.promise;
  });
  try {
    await writeStarted.promise;
    modelRelease.resolve();
    await waitUntil(() => stat(join(f.stateDir, 'title-session-a.lock')).then(() => true, () => false), 'commit did not reach the title lock');
    f.rows.get(conversationId).annotations = { pinned: false, tags: ['new-tags'], archived: true };
  } finally {
    writeRelease.resolve();
    await blocker;
  }
  assert.equal((await run).updated, true);
  assert.deepEqual(lockedReads, [false, true]);
  assert.deepEqual(f.updates[0].annotations, {
    pinned: false, tags: ['new-tags'], archived: true, title: '🐛 Fix｜Cache invalidation',
  });
});

test('background preserves slash subjects from the transcript through first and dynamic model prompts', async t => {
  const modelRequests = [];
  const f = await fixture(t, { modelRequests, model: body =>
    body.messages[1].content.includes('文档补充示例') ? '文档｜帮助示例' : '修复｜临时目录保护' });
  await f.store.updateSettings({ mode: 'background', dynamicRetitle: true,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const conversationId = 'session-a';
  const first = '/goal /tmp 不要删除';
  await f.transcript(conversationId, [first]);
  assert.equal((await f.service.runBackground({ conversationId, lastUserInput: first })).updated, true);
  const followUp = '/plan /help 文档补充示例';
  await f.transcript(conversationId, [first, followUp]);
  assert.equal((await f.service.runBackground({ conversationId, lastUserInput: followUp })).updated, true);
  assert.equal(JSON.parse(modelRequests[0].messages[1].content.split('\n').at(-1))[0].text, '/tmp 不要删除');
  assert.deepEqual(JSON.parse(modelRequests[1].messages[1].content).messages.map(message => message.text),
    ['/tmp 不要删除', '/help 文档补充示例']);
});

test('background mode uses model for first and material changes, keeps an accurate title, and deduplicates completed turns', async t => {
  const modelRequests = [];
  const f = await fixture(t, {
    modelRequests,
    model: body => {
      const prompt = body.messages[1].content;
      if (prompt.includes('Add a deployment checklist')) return 'release|Deployment checklist';
      if (prompt.includes('Thanks')) return '🐛 Fix｜Cache eviction';
      return 'fix|Cache eviction';
    },
  });
  const baseUrl = `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`;
  await f.store.updateSettings({ mode: 'background', dynamicRetitle: true, backgroundProvider: { kind: 'openai-compatible', baseUrl, model: 'mock' } });
  let messages = ['Fix the cache invalidation'];
  const transcriptPath = await f.transcript('session-a', messages);
  const invoke = () => f.service.runBackground({ conversationId: 'session-a', transcriptPath, lastUserInput: messages.at(-1) });
  assert.equal((await invoke()).source, 'llm');
  assert.equal(f.rows.get('session-a').annotations.title, '🐛 Fix｜Cache eviction');
  messages.push('Thanks');
  await f.transcript('session-a', messages);
  assert.equal((await invoke()).reason, 'UNCHANGED');
  assert.equal((await invoke()).reason, 'ALREADY_EVALUATED');
  messages.push('Add a deployment checklist');
  await f.transcript('session-a', messages);
  assert.equal((await invoke()).title, '🚀 Release｜Deployment checklist');
  assert.equal(modelRequests.length, 3);
  assert.match(modelRequests[1].messages[0].content, /exactly unchanged/);
  assert.equal(f.store.getState().conversations['session-a'].lastEvaluatedTurn, 3);

  const conversationId = 'session-a';
  const firstTitle = '🐛 Fix｜Cache eviction';
  const currentTitle = '🚀 Release｜Deployment checklist';
  const nativeTitle = 'Original cache title';
  const previousTitle = async () => (await f.service.dashboard()).conversations.find(row => row.conversationId === conversationId).previousTitle;
  const restore = expectedTitle => f.service.restorePreviousTitle({ conversationId, expectedTitle });
  assert.equal(await previousTitle(), firstTitle);
  const preview = await f.service.previewHistory({ filter: 'all' });
  assert.equal(preview.items.find(row => row.conversationId === conversationId).previousTitle, firstTitle);
  await assert.rejects(restore(firstTitle), { code: 'TITLE_CHANGED' });
  await f.service.toggleLock({ conversationId, locked: true });
  await assert.rejects(restore(currentTitle), { code: 'LOCKED' });
  assert.equal(f.updates.length, 2);
  await f.service.toggleLock({ conversationId, locked: false });

  assert.deepEqual(await restore(currentTitle), { restored: true, conversationId, title: firstTitle, previousTitle: nativeTitle });
  assert.equal(await previousTitle(), nativeTitle);
  assert.equal((await invoke()).reason, 'ALREADY_EVALUATED');
  assert.deepEqual(await restore(firstTitle), { restored: true, conversationId, title: nativeTitle, previousTitle: null });
  assert.equal(await previousTitle(), null);
  assert.deepEqual(f.rows.get(conversationId).annotations, { pinned: true, tags: ['work'], title: '' });
  await assert.rejects(restore(nativeTitle), { code: 'NO_PREVIOUS_TITLE' });
  await f.store.updateSettings({ dynamicHistoryRetitle: true });
  assert.equal((await invoke()).reason, 'ALREADY_EVALUATED');
  assert.equal(modelRequests.length, 3);
});

test('legacy automatic history restores only once and manual writes keep the last five titles', async t => {
  const f = await fixture(t);
  const conversationId = 'session-a';
  const rename = theme => f.service.setSessionTitle({ conversationId, type: 'fix', theme, force: true });
  const unlock = () => f.service.toggleLock({ conversationId, locked: false });
  const previousTitle = async () => (await f.service.dashboard()).conversations.find(row => row.conversationId === conversationId).previousTitle;
  const row = f.rows.get(conversationId);
  const oldTitle = '🐛 Fix｜Cache routing';
  assert.equal(await previousTitle(), null);
  await unlock();
  assert.equal(await previousTitle(), null);
  const state = f.store.getState();
  state.conversations[conversationId] = { source: 'llm', generatedTitle: oldTitle, originalTitle: row.state.summary };
  f.store.saveState(state);
  row.annotations.title = oldTitle;
  assert.equal(await previousTitle(), row.state.summary);
  await f.service.restorePreviousTitle({ conversationId, expectedTitle: oldTitle });
  assert.equal(await previousTitle(), null);

  const titles = [];
  for (const theme of ['Cache routing', 'Cache expiry', 'Cache serialization', 'Cache migration', 'Cache metrics', 'Cache alerts']) {
    const result = await rename(theme);
    assert.equal(result.updated, true);
    titles.push(result.title);
    await unlock();
  }
  assert.deepEqual(f.store.getState().conversations[conversationId].previousTitles.map(item => item.title), titles.slice(0, 5));
  while (titles.length > 1) {
    const result = await f.service.restorePreviousTitle({ conversationId, expectedTitle: titles.pop() });
    assert.equal(result.title, titles.at(-1));
  }
  assert.equal(await previousTitle(), null);
});

test('dynamic retitles keep Chinese labels across short English follow-ups', async t => {
  const modelRequests = [];
  const f = await fixture(t, {
    modelRequests,
    model: body => body.messages[1].content.includes('PR #12') ? 'Fix｜登录回调与流水线' : 'Fix｜登录回调',
  });
  await f.store.updateSettings({
    mode: 'background', dynamicRetitle: true,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' },
  });
  const messages = ['修复登录回调', ...Array.from({ length: 8 }, (_, index) => `检查回调日志 ${index + 1}`)];
  await f.transcript('session-a', messages.slice(0, 1));
  const invoke = lastUserInput => f.service.runBackground({ conversationId: 'session-a', lastUserInput });
  assert.equal((await invoke(messages[0])).title, '🐛 修复｜登录回调');

  messages.push('retry CI');
  await f.transcript('session-a', messages);
  assert.equal((await invoke('retry CI')).reason, 'UNCHANGED');
  assert.equal(f.updates.length, 1);
  assert.match(modelRequests[1].messages[0].content, /^为编程助手会话生成标题/);
  assert.equal(f.rows.get('session-a').annotations.title, '🐛 修复｜登录回调');

  messages.push('PR #12');
  await f.transcript('session-a', messages);
  assert.equal((await invoke('PR #12')).title, '🐛 修复｜登录回调与流水线');

  await f.transcript('session-a', [...messages, '/plan 设计登录恢复流程']);
  const changed = await f.service.setSessionTitle({ conversationId: 'session-a', type: 'design', theme: '登录恢复流程' }, { mode: 'background' });
  assert.equal(changed.title, '🎨 设计｜登录恢复流程');
});

test('unconfigured background first-title fallback reports heuristic and diagnostics', async t => {
  const f = await fixture(t);
  await f.store.updateSettings({ mode: 'background' });
  const result = await f.service.runBackground({ conversationId: 'session-a' });
  assert.equal(result.source, 'heuristic');
  assert.equal(result.providerError, 'PROVIDER_UNCONFIGURED');
  assert.equal(result.updated, true);
  assert.equal(JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8')).conversations['session-a'].source, 'heuristic');
});

test('bundled CLI diagnoses and manually renames within an explicit plugin data directory', async t => {
  const f = await fixture(t);
  const cli = join(root, 'bin/agy-title-cli.mjs');
  const execute = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    [cli, '--data-dir', f.stateDir, ...args], { env: { ...process.env, ...f.env } })).stdout);
  assert.equal((await execute('--status')).ls.connected, true);
  assert.equal((await execute('--set-settings', '{"dynamicHistoryRetitle":true}')).dynamicHistoryRetitle, true);
  const renamed = await execute('--set', '--type', 'fix', '--theme', 'Cache refresh', '--force');
  assert.deepEqual(renamed, { updated: true, conversationId: 'session-a', title: '🐛 Fix｜Cache refresh',
    source: 'manual', locked: true });
  assert.equal((await execute('--status')).locked, true);
});

test('registered Stop hook dispatches the bundled worker against the mock language server', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  await f.store.updateSettings({ mode: 'background' });
  const manifest = JSON.parse(await readFile(join(root, 'hooks.json'), 'utf8'));
  const command = manifest['Session Title'].Stop[0].command;
  const child = spawnHost(command, {
    cwd: root,
    env: { ...process.env, ...f.env, PLUGIN_ROOT: root, PLUGIN_DATA: f.stateDir, AGY_SESSION_TITLE_HOOK: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stdin.end(JSON.stringify({ conversationId: 'session-a', transcriptPath: f.adapter.transcriptFor('session-a'), fullyIdle: true }));
  const exit = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  assert.equal(exit, 0);
  assert.equal(stdout, '{}\n');
  await waitUntil(() => f.store.getWorkerStatus(), 'Stop did not start the bundled worker');
  assert.equal(f.store.getWorkerStatus()?.source, 'heuristic');
  assert.equal(f.store.getWorkerStatus()?.code, 'PROVIDER_UNCONFIGURED');
  assert.equal(f.rows.get('session-a').annotations.title, '🐛 Fix｜cache invalidation');
});

test('registered Stop acknowledges both default and explicit zero-config before refreshing the bridge', { timeout: 8000 }, async t => {
  const manifest = JSON.parse(await readFile(join(root, 'hooks.json'), 'utf8'));
  const command = manifest['Session Title'].Stop[0].command;
  for (const configured of [false, true]) {
    let releaseProbe;
    const pendingProbe = new Promise(resolve => { releaseProbe = resolve; });
    const f = await fixture(t, { beforeList: () => pendingProbe });
    if (configured) await f.store.updateSettings({ mode: 'zero-config' });
    const started = performance.now();
    try {
      const { stdout } = await execHost(command, {
        cwd: root, timeout: 2000,
        env: { ...minimalEnv, ...f.env, PLUGIN_DATA: f.stateDir, PLUGIN_ROOT: root },
      });
      assert.equal(stdout, '{}\n');
      assert.equal(f.store.readBridge(), undefined);
      t.diagnostic(`Registered zero-config Stop (${configured ? 'explicit' : 'default'}): ${(performance.now() - started).toFixed(1)} ms`);
    } finally {
      releaseProbe();
    }
    for (let attempt = 0; attempt < 65 && !f.store.readBridge(); attempt += 1) await delay(40);
    assert.equal(f.store.readBridge()?.address, f.env.ANTIGRAVITY_LS_ADDRESS);
    assert.equal(f.store.getWorkerStatus(), null);
  }
});

test('bundled worker accepts the legacy command-line input flag', async t => {
  const f = await fixture(t);
  await promisify(execFile)(process.execPath, [
    join(root, 'dist/worker.mjs'), '--input', JSON.stringify({ conversationId: 'session-a' }),
  ], { env: { ...f.env, PLUGIN_DATA: f.stateDir } });
  assert.equal(f.store.getWorkerStatus().code, 'WRONG_MODE');
});

test('bundled worker recovers a failed first title on Turn 2 and retains the error in recent status', async t => {
  const conversationId = 'session-a';
  let rejectUpdate = true;
  const f = await fixture(t, { reject: () => rejectUpdate, model: () => 'fix|Cache eviction' });
  await f.store.updateSettings({
    mode: 'background', dynamicRetitle: true, dynamicHistoryRetitle: false,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' },
  });
  const invoke = lastUserInput => promisify(execFile)(process.execPath, [
    join(root, 'dist/worker.mjs'), '--input', JSON.stringify({ conversationId, lastUserInput }),
  ], { env: { ...f.env, PLUGIN_DATA: f.stateDir } });
  const messages = ['Fix the cache invalidation', 'Cover expiring keys as well'];
  await assert.rejects(invoke(messages[0]), { code: 1 });
  const pending = f.store.getState().conversations[conversationId];
  assert.equal(pending.autoTitlePending, true);
  assert.equal(pending.lastErrorCode, 'LS_HTTP_ERROR');
  assert.equal(pending.historical, false);
  const { recent, ...failure } = f.store.getWorkerStatus();
  assert.equal(failure.conversationId, conversationId);
  assert.equal(failure.code, 'LS_HTTP_ERROR');
  assert.equal(failure.message, 'UpdateConversation returned HTTP 502.');
  assert.deepEqual(recent, [failure]);

  rejectUpdate = false;
  await f.transcript(conversationId, messages);
  await invoke(messages[1]);
  assert.equal(f.rows.get(conversationId).annotations.title, '🐛 Fix｜Cache eviction');
  const record = f.store.getState().conversations[conversationId];
  assert.equal(record.historical, false);
  assert.equal(record.lastEvaluatedTurn, 2);
  assert.equal(record.autoTitlePending, undefined);
  assert.equal(record.lastErrorCode, undefined);
  const { recent: history, ...success } = f.store.getWorkerStatus();
  assert.equal(success.code, 'UPDATED');
  assert.equal(success.conversationId, conversationId);
  assert.equal(success.updated, true);
  assert.deepEqual(history, [success, failure]);
});

test('background titles a session first seen on Turn 2 since tracking but skips older history', async t => {
  const f = await fixture(t, { model: () => 'fix|Cache eviction' });
  await f.store.updateSettings({
    mode: 'background', dynamicRetitle: true, dynamicHistoryRetitle: false,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' },
  });
  const trackingSince = '2026-11-02T00:00:00.000Z';
  f.store.saveState({ ...f.store.getState(), trackingSince });
  const invoke = async (conversationId, messages, firstCreatedAt) => {
    const transcriptPath = f.adapter.transcriptFor(conversationId);
    const rows = ['/status', ...messages].map((content, index) => ({
      type: 'USER_INPUT', content, created_at: index === 1 ? firstCreatedAt : '2026-11-03T00:00:00.000Z',
    }));
    await writeFile(transcriptPath, rows.map(JSON.stringify).join('\n') + '\n');
    return f.service.runBackground({ conversationId, transcriptPath, lastUserInput: messages.at(-1) });
  };
  const active = await invoke('session-a', ['Fix the cache invalidation', 'Cover expiring keys'], trackingSince);
  assert.equal(active.updated, true);
  assert.equal(f.rows.get('session-a').annotations.title, '🐛 Fix｜Cache eviction');
  assert.equal(f.store.getState().conversations['session-a'].historical, false);
  const older = await invoke('session-b', ['Write the pagination guide', 'Add a cursor example'], '2026-11-01T23:59:59.999Z');
  assert.equal(older.reason, 'HISTORY_DISABLED');
  assert.equal(f.rows.get('session-b').annotations.title, undefined);
  assert.equal(f.store.getState().conversations['session-b'], undefined);
  assert.equal(f.updates.length, 1);
});

test('ID-based history preview keeps snapshot order after list changes', async t => {
  const f = await fixture(t, { model: () => 'fix|Pagination defaults' });
  await f.store.updateSettings({
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' },
  });
  for (const id of ['session-c', 'session-d', 'session-e']) {
    f.rows.set(id, { id, state: { summary: 'Fix pagination' }, annotations: {} });
  }
  const first = await f.service.previewHistory({ useModel: true, limit: 1 });
  assert.deepEqual(first.candidateIds, ['session-a', 'session-b', 'session-c', 'session-d', 'session-e']);
  f.rows.delete('session-b');
  f.rows.set('session-new', { id: 'session-new', state: { summary: 'New session' }, annotations: {} });
  f.rows.get('session-c').annotations.title = '🐛 Fix｜Pagination config';
  const page = await f.service.previewHistory({
    conversationIds: ['session-e', 'session-b', 'session-c', 'session-d'], filter: 'unformatted',
    useModel: true, offset: 20, limit: 1,
  });
  assert.deepEqual(page.items.map(row => row.conversationId), ['session-e', 'session-c', 'session-d']);
  assert.equal(page.items[1].formatted, true);
  assert.equal(page.hasMore, false);
  assert.equal(page.candidateIds, undefined);
});

test('opening a disconnected panel tells the assistant how to establish a bridge', async t => {
  const f = await fixture(t);
  const plugin = join(f.dir, "plugin's $(false) `false`");
  await mkdir(join(plugin, 'dist'), { recursive: true });
  await mkdir(join(plugin, 'bin'));
  await copyFile(join(root, 'dist/server.mjs'), join(plugin, 'dist/server.mjs'));
  const cli = join(plugin, 'bin/agy-title-cli.mjs');
  await writeFile(cli, 'console.log(JSON.stringify(process.argv.slice(1)));\n');
  const client = new Client({ name: 'missing-bridge-test', version: '0.1.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [join(plugin, 'dist/server.mjs'), `--data-dir=${f.stateDir}`],
    env: { AGY_SESSION_TITLE_LOCAL_ROOT: f.env.AGY_SESSION_TITLE_LOCAL_ROOT }, stderr: 'pipe' });
  t.after(() => client.close());
  await client.connect(transport);
  const opened = await client.callTool({ name: 'open_session_title_panel', arguments: {} });
  assert.match(opened.content[0].text, /LS_ENV_MISSING/);
  const command = opened.structuredContent.message.match(/run (node .* --cache-ls --data-dir .*) in the current/)?.[1];
  assert.ok(command);
  const { stdout } = await execHost(command, { env: minimalEnv });
  assert.deepEqual(JSON.parse(stdout), [await realpath(cli), '--cache-ls', '--data-dir', f.stateDir]);
});

test('model history preview pages all candidates without a twelve-row model cutoff', async t => {
  const requests = [];
  const f = await fixture(t, { modelRequests: requests, model: () => 'docs|Pagination guide' });
  for (let i = 0; i < 31; i++) {
    const id = `model-${i}`;
    f.rows.set(id, { id, state: { summary: `Old ${i}` }, annotations: {} });
    await f.transcript(id, [`Write pagination guide number ${i}`]);
  }
  await f.store.updateSettings({ backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const all = [];
  for (let offset = 0; offset < 33; offset += 8) {
    const preview = await f.service.previewHistory({ useModel: true, offset });
    assert.equal(preview.offset, offset);
    assert.equal(preview.limit, 8);
    assert.equal(preview.totalCandidates, 33);
    assert.equal(preview.hasMore, offset + 8 < 33);
    assert.equal(preview.modelFailureCount, 0);
    assert.equal(preview.modelSuccessCount, preview.items.length);
    all.push(...preview.items);
  }
  assert.equal(requests.length, 33);
  assert.equal(all.length, 33);
  assert.equal(new Set(all.map(item => item.conversationId)).size, 33);
  assert.ok(all.every(item => item.source === 'llm'));
  const local = await f.service.previewHistory({ offset: 30, limit: 2 });
  assert.equal(local.items.length, 2);
  assert.equal(local.totalCandidates, 33);
  assert.equal(local.hasMore, true);
  assert.equal((await f.service.previewHistory()).limit, 50);
  await assert.rejects(f.service.previewHistory({ offset: -1 }), { code: 'INVALID_PAGINATION' });
  await assert.rejects(f.service.previewHistory({ limit: 51 }), { code: 'INVALID_PAGINATION' });
  assert.deepEqual(requests[0].messages.map(message => message.role), ['system', 'user']);
});

test('model preview uses an unformatted original title if the transcript is missing', async t => {
  const requests = [];
  const f = await fixture(t, { modelRequests: requests, model: () => '修复｜旧会话标题生成' });
  f.rows.set('missing', { id: 'missing', state: { summary: '帮我修复旧会话标题生成的问题' }, annotations: {} });
  await f.store.updateSettings({ backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const preview = await f.service.previewHistory({ useModel: true });
  const row = preview.items.find(item => item.conversationId === 'missing');
  assert.equal(row.title, '帮我修复旧会话标题生成的问题');
  assert.equal(row.firstUserMessage, '');
  assert.equal(row.source, 'llm');
  assert.equal(row.suggestedTitle, '🐛 修复｜旧会话标题生成');
  assert.ok(requests.some(request => request.messages[1].content.includes(row.title)));
});

test('transcripts extract user requests and discard metadata, empty messages, and control commands', async t => {
  const requests = [];
  const f = await fixture(t, { modelRequests: requests, model: () => '修复｜OpenCode 指令验证' });
  const path = await f.transcript('session-a', [
    '<ADDITIONAL_METADATA>only metadata</ADDITIONAL_METADATA>',
    '<USER_REQUEST> /compact </USER_REQUEST><ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>',
    '/clear',
    '<USER_REQUEST>修复 OpenCode bug</USER_REQUEST><ADDITIONAL_METADATA>secret</ADDITIONAL_METADATA><USER_SETTINGS_CHANGE>config</USER_SETTINGS_CHANGE><SYSTEM_MESSAGE>noise</SYSTEM_MESSAGE>',
    '/STATUS brief',
    '/plan /review',
    '/plan 修复登录',
    '/antigravity-codex-commander 请帮我研究 OpenCode',
    '<USER_REQUEST>继续</USER_REQUEST><USER_REQUEST>谢谢</USER_REQUEST>',
    '<USER_REQUEST>孤立标签',
  ]);
  assert.deepEqual(await readUserMessages(path), {
    messages: ['修复 OpenCode bug', '修复登录', '请帮我研究 OpenCode', '继续\n谢谢', '孤立标签'],
    turns: 5,
  });
  assert.equal((await f.service.dashboard()).conversations[0].firstUserMessage, '修复 OpenCode bug');
  await f.store.updateSettings({ backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  await f.service.previewHistory({ useModel: true });
  const request = requests.find(item => item.messages[1].content.includes('修复 OpenCode bug'));
  assert.ok(request);
  assert.match(request.messages[0].content, /类型｜主题/);
  assert.doesNotMatch(JSON.stringify(request), /USER_REQUEST|ADDITIONAL_METADATA|secret|USER_SETTINGS_CHANGE/);
});

test('bundled worker skips event, LS and transcript child inputs without touching titles or recent status', async t => {
  const modelRequests = [];
  const f = await fixture(t, { modelRequests, model: () => 'fix|Cache invalidation' });
  await f.store.updateSettings({ mode: 'background', dynamicRetitle: true, dynamicHistoryRetitle: true,
    backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const worker = event => execute(process.execPath, [join(root, 'dist/worker.mjs'), '--input', JSON.stringify(event)],
    { env: { ...f.env, PLUGIN_DATA: f.stateDir } });
  await worker({ conversationId: 'session-a' });
  const baseline = f.store.getState();
  const previous = f.store.getWorkerStatus();
  await worker({ conversationId: 'session-a', nesting_depth: 1, lastUserInput: 'Synthetic' });
  const childId = 'session-b';
  const child = f.rows.get(childId);
  child.metadata = { parentConversationId: 'session-a' };
  await worker({ conversationId: childId });
  child.metadata = { nesting_depth: 3 };
  await worker({ conversationId: childId });
  delete child.metadata;
  const fakeHuman = [
    { type: 'USER_INPUT', source: 'USER_IMPLICIT', content: 'Write synthetic docs' },
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', nesting_depth: 1, content: 'Write nested docs' },
    { role: 'user', source: 'SYSTEM', content: 'Write injected docs' },
  ];
  await writeFile(f.adapter.transcriptFor(childId), fakeHuman.map(JSON.stringify).join('\n') + '\n');
  await worker({ conversationId: childId, lastUserInput: 'Write synthetic docs' });
  assert.deepEqual(f.store.getState(), baseline);
  assert.deepEqual(f.store.getWorkerStatus(), previous);
  assert.equal(f.updates.length, 1);
  assert.equal(modelRequests.length, 1);
});

test('zero-config MCP handles slash modes, dynamic history, manual edits, locale and mode changes', async t => {
  const f = await fixture(t);
  const client = new Client({ name: 'zero-config-matrix', version: '0.1.0' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/session-title-mcp.mjs')],
    env: { ...f.env, PLUGIN_DATA: f.stateDir } }));
  const setTitle = async args => (await client.callTool({ name: 'set_session_title', arguments: args })).structuredContent;
  const live = 'session-a';
  const history = 'session-b';
  const first = '/goal 修复缓存失效';
  const liveRow = f.rows.get(live);
  liveRow.annotations.title = '修复缓存…';
  await f.transcript(live, [first, '/compact']);
  assert.equal((await setTitle({ conversationId: live, type: 'fix', theme: '缓存失效' })).reason, 'CONTROL_COMMAND');
  await f.transcript(live, [first]);
  const suggestions = await Promise.all(['缓存失效', '缓存回调'].map(theme =>
    setTitle({ conversationId: live, type: 'fix', theme, userMessage: first })));
  assert.equal(suggestions.filter(result => result.updated).length, 1);
  assert.match(liveRow.annotations.title, /^🐛 修复｜缓存/);
  assert.equal(f.store.getState().conversations[live].lockedByUser, false);
  await f.store.updateSettings({ dynamicRetitle: true, locale: 'en' });
  assert.equal((await setTitle({ conversationId: live, type: 'design', theme: '会话面板' })).reason, 'ALREADY_EVALUATED');
  await f.transcript(live, [first, '/plan 设计会话面板']);
  assert.equal((await setTitle({ conversationId: live, type: 'design', theme: '会话面板' })).title, '🎨 Design｜会话面板');
  liveRow.annotations.title = 'Owner edit';
  await f.transcript(live, [first, '/plan 设计会话面板', '/learn 研究历史索引']);
  assert.equal((await setTitle({ conversationId: live, type: 'research', theme: '历史索引' })).reason, 'LOCKED');
  assert.equal((await setTitle({ conversationId: live, type: 'research', theme: '历史索引', force: true })).reason, 'LOCKED');

  await f.store.updateSettings({ autoTitle: false, dynamicRetitle: false, dynamicHistoryRetitle: true, locale: 'zh' });
  const oldRow = f.rows.get(history);
  oldRow.annotations.title = 'Native old title';
  assert.equal((await setTitle({ conversationId: history, type: 'docs', theme: 'Cursor pagination' })).title, '📝 文档｜Cursor pagination');
  oldRow.annotations.title = 'Custom history name';
  await f.store.updateSettings({ lockUserEditedTitle: false });
  await f.transcript(history, ['Write an API guide', 'Add examples', '/boost Document cursor migration']);
  assert.equal((await setTitle({ conversationId: history, type: 'docs', theme: 'Cursor migration' })).title, '📝 文档｜Cursor migration');

  await f.store.updateSettings({ mode: 'background' });
  await f.transcript(history, ['Write an API guide', 'Add examples', 'Document cursor migration', 'Explain query limits']);
  assert.equal((await setTitle({ conversationId: history, type: 'docs', theme: 'Query limits' })).reason, 'WRONG_MODE');
  await runPre(f, { ...preEvent, conversationId: history, lastUserInput: 'Explain query limits' }, f.env);
  assert.equal(f.store.getWorkerStatus(), null);
  await f.store.updateSettings({ mode: 'zero-config' });
  oldRow.metadata = { nestingDepth: 1 };
  assert.equal((await setTitle({ conversationId: history, type: 'docs', theme: 'Query limits' })).reason, 'CHILD_CONVERSATION');
  delete oldRow.metadata;
  await f.transcript(history, ['<SYSTEM_MESSAGE>injected task</SYSTEM_MESSAGE>']);
  assert.equal((await setTitle({ conversationId: history, type: 'docs', theme: 'Query limits' })).reason, 'TRANSCRIPT_UNAVAILABLE');
});

test('background default titles only the first turn, unless dynamic retitling is enabled', async t => {
  const requests = [];
  const f = await fixture(t, { modelRequests: requests, model: () => 'fix|Cache eviction' });
  await f.store.updateSettings({ mode: 'background', backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  assert.equal((await f.service.runBackground({ conversationId: 'session-a' })).updated, true);
  await f.transcript('session-a', ['Fix the cache invalidation', 'Thanks']);
  assert.equal((await f.service.runBackground({ conversationId: 'session-a' })).reason, 'DYNAMIC_DISABLED');
  assert.equal(requests.length, 1);
  await f.store.updateSettings({ dynamicRetitle: true });
  await f.service.runBackground({ conversationId: 'session-a' });
  assert.equal(requests.length, 2);
});

test('preview gives each concurrent model call its own timeout and reports failures', async t => {
  const requests = [];
  const f = await fixture(t, { modelRequests: requests,
    modelDelay: body => body.messages[1].content.includes('cache invalidation') ? 150 : 5,
    model: () => 'docs|Pagination guide' });
  for (let i = 0; i < 4; i++) {
    const id = `timeout-${i}`;
    f.rows.set(id, { id, state: { summary: `Old ${i}` }, annotations: {} });
    await f.transcript(id, [`Write pagination guide ${i}`]);
  }
  await f.store.updateSettings({ backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });
  const timeout = AbortSignal.timeout;
  AbortSignal.timeout = ms => timeout(ms === 25_000 ? 60 : ms);
  let preview;
  try { preview = await f.service.previewHistory({ useModel: true }); } finally { AbortSignal.timeout = timeout; }
  assert.equal(requests.length, 6);
  assert.equal(preview.modelSuccessCount, 5);
  assert.equal(preview.modelFailureCount, 1);
  assert.equal(preview.items[0].providerError, 'PROVIDER_FAILED');
  assert.equal(preview.items[4].source, 'llm');
  assert.equal(preview.items[5].source, 'llm');
});

test('blank zero-turn conversations without a title are excluded from dashboard and model preview', async t => {
  const requests = [];
  const f = await fixture(t, { modelRequests: requests, model: () => 'fix|Session cleanup' });
  f.rows.set('blank-empty', { id: 'blank-empty', state: { summary: '' }, annotations: {} });
  f.rows.set('blank-control-only', { id: 'blank-control-only', state: { summary: '   ' }, annotations: {} });
  await f.transcript('blank-control-only', ['/clear', '<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>']);
  await f.store.updateSettings({ backgroundProvider: { kind: 'openai-compatible', baseUrl: `${f.env.ANTIGRAVITY_LS_ADDRESS}/v1`, model: 'mock' } });

  const board = await f.service.dashboard();
  assert.equal(board.conversations.some(row => row.conversationId === 'blank-empty' || row.conversationId === 'blank-control-only'), false);

  const previewAll = await f.service.previewHistory({ useModel: true });
  assert.equal(previewAll.items.some(row => row.conversationId === 'blank-empty' || row.conversationId === 'blank-control-only'), false);
  assert.equal(previewAll.modelFailureCount, 0);

  const previewByIds = await f.service.previewHistory({
    conversationIds: ['blank-empty', 'blank-control-only', 'session-b'],
    useModel: true,
  });
  assert.deepEqual(previewByIds.items.map(row => row.conversationId), ['session-b']);
  assert.equal(previewByIds.totalCandidates, 1);
  assert.equal(previewByIds.modelFailureCount, 0);
});
