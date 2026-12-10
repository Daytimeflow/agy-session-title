import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { automaticPolicy, createStore, DEFAULT_SETTINGS, endpointScope, observeTitle, parseSettingsPatch } from '../src/core/store.mjs';

test('bridge hint timestamps expire independently and legacy hints can retry', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-bridge-hints-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = 1_000_000;
  const store = createStore(dir, {}, { clock: () => now, bridgeHintCooldownMs: 90_000 });
  writeFileSync(join(dir, 'bridge-hint.json'), JSON.stringify({ conversationIds: ['old'], hintedAt: now }), { mode: 0o600 });
  now += 45_000;
  assert.equal(await store.claimBridgeHint('old'), false);
  assert.equal(await store.claimBridgeHint('another'), true);
  now += 45_000;
  assert.equal(await store.claimBridgeHint('old'), true);
  now += 45_000;
  assert.equal(await store.claimBridgeHint('old'), false);
  assert.equal(await store.claimBridgeHint('another'), true);
});

test('settings default values, concurrent writes, validation, and private secret isolation', async t => {
  const legacyFixture = 'legacy';
  const dir = mkdtempSync(join(tmpdir(), 'agy-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createStore(dir, {});
  assert.equal(DEFAULT_SETTINGS.dynamicRetitle, false);
  assert.deepEqual(store.getSettings(), DEFAULT_SETTINGS);
  await Promise.all([store.updateSettings({ mode: 'background' }), store.updateSettings({ autoTitle: false })]);
  assert.equal(createStore(dir).getSettings().mode, 'background');
  assert.equal(store.getSettings().autoTitle, false);

  const provider = { kind: 'openai-compatible', baseUrl: 'https://example.com/v1', model: 'model' };
  const result = await store.updateSettings({ backgroundProvider: provider }, 'unit-test-key');
  assert.equal(result.hasApiKey, true);
  assert.equal(store.getApiKey(provider), 'unit-test-key');
  assert.equal(store.getApiKey({ ...provider, baseUrl: 'https://other.example/v1' }), undefined);
  assert.equal(store.getApiKey({ ...provider, baseUrl: 'https://example.com/other/v1' }), undefined);
  assert.equal(store.getApiKey({ ...provider, baseUrl: 'https://example.com/v1/chat/completions/' }), 'unit-test-key');
  for (const value of [result, store.settingsView(), readFileSync(join(dir, 'settings.json'), 'utf8')]) {
    assert.ok(!JSON.stringify(value).includes('unit-test-key'));
  }
  if (process.platform === 'win32') assert.equal(statSync(join(dir, 'secrets.json')).isFile(), true);
  else assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(join(dir, 'secrets.json'))).endpoint, 'https://example.com/v1');
  writeFileSync(join(dir, 'secrets.json'), JSON.stringify({ origin: 'https://example.com', apiKey: legacyFixture }));
  assert.equal(store.getApiKey({ ...provider, baseUrl: 'https://example.com/' }), 'legacy');
  assert.equal(store.getApiKey(provider), 'legacy');
  assert.equal(store.getApiKey({ ...provider, baseUrl: 'https://example.com/other/v1' }), undefined);
  assert.equal(store.getApiKey({ ...provider, baseUrl: 'https://other.example/v1' }), undefined);
  await assert.rejects(store.updateSettings({ maxBytes: 120 }), { code: 'INVALID_SETTINGS' });
  await assert.rejects(store.updateSettings({ backgroundProvider: { ...provider, baseUrl: 'https://secret@host.example' } }), { code: 'INVALID_SETTINGS' });
  assert.equal((await store.updateSettings({}, '')).hasApiKey, false);
});

test('API formats scope saved credentials to normalized service endpoints and keep legacy settings readable', async t => {
  const environmentFixture = ['env', 'only', 'secret'].join('-');
  const expectedSaved = ['saved', 'only', 'secret'].join('-');
  const dir = mkdtempSync(join(tmpdir(), 'agy-api-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createStore(dir, { CLOUD_KEY: environmentFixture });
  const cases = [
    ['openai-compatible', '/compatible-mode/v1', '/chat/completions/'],
    ['anthropic-messages', '/api/anthropic', '/messages/'],
    ['google-gemini', '/v1beta', '/'],
  ];
  for (const [kind, prefix, suffix] of cases) {
    const baseUrl = 'https://example.com' + prefix;
    const provider = { kind, baseUrl: baseUrl + suffix, model: 'model' };
    const view = await store.updateSettings({ backgroundProvider: provider }, 'saved-only-secret');
    assert.equal(view.hasApiKey, true);
    assert.doesNotMatch(JSON.stringify(view), /saved-only-secret|env-only-secret/);
    assert.equal(store.getSettings().backgroundProvider.kind, kind);
    assert.equal(store.getApiKey({ ...provider, baseUrl }), 'saved-only-secret');
    assert.equal(store.getApiKey({ ...provider, baseUrl: baseUrl + '/other' }), undefined);
    assert.equal(store.getApiKey({ ...provider, baseUrl: baseUrl.replace('example.com', 'another.example') }), undefined);
    assert.equal(store.getApiKey({ ...provider, apiKeyEnv: 'CLOUD_KEY' }), 'env-only-secret');
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')),
      { apiKey: expectedSaved, endpoint: baseUrl, origin: 'https://example.com' });
    if (process.platform === 'win32') assert.equal(statSync(join(dir, 'secrets.json')).isFile(), true);
  else assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600);
  }
  for (const prefix of ['/v1', '/v1beta', '/api/paas/v4', '/api/v3', '/anthropic']) {
    assert.equal(endpointScope('https://example.com' + prefix + '/responses//').path, prefix);
  }
  for (const baseUrl of ['http://example.com/v1', 'https://user:password@example.com', 'https://example.com/?',
    'https://example.com/#', 'https://example.com/?key=private', 'https://example.com/#private']) {
    assert.throws(() => parseSettingsPatch({ backgroundProvider: { kind: 'google-gemini', baseUrl } }), { code: 'INVALID_SETTINGS' });
  }
});

test('automatic mode policies distinguish first turn, resumed history, and tracked changes', () => {
  const evaluate = (settings, input) => automaticPolicy({
    settings: { ...DEFAULT_SETTINGS, ...settings }, mode: 'zero-config', ...input,
  });
  assert.equal(evaluate({}, { turns: 1 }), undefined);
  assert.equal(evaluate({ autoTitle: false }, { turns: 1 }), 'AUTO_TITLE_DISABLED');
  assert.equal(evaluate({}, { turns: 2 }), 'HISTORY_DISABLED');
  assert.equal(evaluate({}, { turns: 2, record: { autoTitlePending: true } }), undefined);
  assert.equal(evaluate({}, { turns: 2, activeSession: true }), undefined);
  assert.equal(evaluate({ autoTitle: false }, { turns: 2, activeSession: true }), 'AUTO_TITLE_DISABLED');
  assert.equal(evaluate({}, { turns: 2, activeSession: true, formatted: true }), 'DYNAMIC_DISABLED');
  assert.equal(evaluate({ dynamicRetitle: true }, { turns: 2, activeSession: true, formatted: true }), undefined);
  assert.equal(evaluate({ dynamicHistoryRetitle: true }, { turns: 2, formatted: true }), undefined);
  assert.equal(evaluate({ autoTitle: false, dynamicHistoryRetitle: true }, { turns: 1 }), 'AUTO_TITLE_DISABLED');
  assert.equal(evaluate({ autoTitle: false, dynamicHistoryRetitle: true }, { turns: 1, record: { historical: true } }), undefined);
  assert.equal(evaluate({ dynamicHistoryRetitle: true, dynamicRetitle: true }, { turns: 0 }), 'TRANSCRIPT_UNAVAILABLE');
  assert.equal(evaluate({}, { turns: 1, activeSession: true, record: { source: 'restore', autoTitlePending: true } }), 'HISTORY_DISABLED');
  assert.equal(evaluate({ dynamicHistoryRetitle: false }, { reason: 'history' }), 'HISTORY_DISABLED');
  assert.equal(evaluate({ dynamicHistoryRetitle: true }, { turns: 2 }), undefined);
  assert.equal(evaluate({ dynamicRetitle: false }, { record: { generatedTitle: 'Tracked' }, turns: 4 }), 'DYNAMIC_DISABLED');
  assert.equal(evaluate({ dynamicRetitle: true }, { record: { generatedTitle: 'Tracked' }, turns: 4 }), undefined);
  assert.equal(evaluate({}, { record: { generatedTitle: 'Tracked', historical: true } }), 'HISTORY_DISABLED');
  const historical = { record: { generatedTitle: 'Tracked', historical: true } };
  assert.equal(evaluate({ dynamicHistoryRetitle: true }, historical), undefined);
  assert.equal(evaluate({ dynamicRetitle: true }, historical), undefined);
  assert.equal(evaluate({ dynamicHistoryRetitle: true }, { record: { generatedTitle: 'Tracked' } }), 'DYNAMIC_DISABLED');
  assert.equal(evaluate({}, { record: { lockedByUser: true }, turns: 1 }), 'LOCKED');
  assert.equal(evaluate({ mode: 'background' }, { turns: 1 }), 'WRONG_MODE');
});

test('automatic switch matrix honors mode, enable, title origin, locale and existing locks', () => {
  const bool = [false, true];
  for (const mode of ['zero-config', 'background']) for (const locale of ['auto', 'zh', 'en']) {
    for (const enabled of bool) for (const autoTitle of bool) for (const dynamicRetitle of bool) {
      for (const dynamicHistoryRetitle of bool) for (const lockUserEditedTitle of bool) {
        const settings = { ...DEFAULT_SETTINGS, mode, locale, enabled, autoTitle, dynamicRetitle, dynamicHistoryRetitle, lockUserEditedTitle };
        const cases = [
          [{ turns: 0 }, false],
          [{ turns: 1 }, autoTitle],
          [{ turns: 3, activeSession: true }, autoTitle],
          [{ turns: 3 }, dynamicHistoryRetitle],
          [{ turns: 3, record: { generatedTitle: 'Plugin title' } }, dynamicRetitle],
          [{ turns: 3, record: { generatedTitle: 'Plugin title', historical: true } }, dynamicRetitle || dynamicHistoryRetitle],
          [{ turns: 3, record: { generatedTitle: 'Plugin title', lockedByUser: true } }, false],
        ];
        for (const [input, expected] of cases) {
          const parameters = { settings, ...input };
          assert.equal(!automaticPolicy({ ...parameters, mode }), Boolean(enabled && expected), JSON.stringify(parameters));
          assert.ok(automaticPolicy({ ...parameters, mode: mode === 'background' ? 'zero-config' : 'background' }));
        }
      }
    }
  }
});

test('first-title cooldown is atomic, expires independently and never changes title state', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-first-title-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let time = 1_000_000;
  const store = createStore(dir, {}, { clock: () => time });
  const claims = await Promise.all(Array.from({ length: 8 }, () => store.claimFirstTitleAttempt('session-a')));
  assert.equal(claims.filter(Boolean).length, 1);
  time += 500;
  assert.equal(await store.claimFirstTitleAttempt('session-b'), true);
  time += 59_499;
  assert.equal(await store.claimFirstTitleAttempt('session-a'), false);
  time += 1;
  assert.equal(await store.claimFirstTitleAttempt('session-a'), true);
  assert.equal(await store.claimFirstTitleAttempt('session-b'), false);
  assert.equal(existsSync(join(dir, 'state.json')), false);
  if (process.platform === 'win32') assert.equal(statSync(join(dir, 'first-title-attempts.json')).isFile(), true);
  else assert.equal(statSync(join(dir, 'first-title-attempts.json')).mode & 0o777, 0o600);
});

test('tracking starts at the earliest valid non-historical record when upgrading state', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-tracking-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createStore(dir, {});
  assert.equal(store.getTrackingSince(), undefined);
  const state = { conversations: {
    newer: { updatedAt: '2026-11-02T00:00:00Z' },
    earliest: { updatedAt: '2026-11-02T01:00:00+02:00', historical: false },
    older: { updatedAt: '2026-10-31T00:00:00Z', historical: true },
    invalid: { updatedAt: 'invalid' },
  }, backups: [] };
  const expected = '2026-11-01T23:00:00.000Z';
  assert.equal(store.getTrackingSince({ ...state, trackingSince: 'invalid' }), expected);
  store.saveState(state);
  assert.equal(store.getState().trackingSince, expected);
  assert.equal(store.getTrackingSince({ ...store.getState(), conversations: {} }), expected);
});

test('worker status preserves the latest fields and the newest 20 flat entries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-worker-status-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createStore(dir, {});
  assert.equal(store.getWorkerStatus(), null);
  const legacy = { updated: false, code: 'WRONG_MODE', updatedAt: '2026-11-01T00:00:00.000Z' };
  writeFileSync(join(dir, 'worker-status.json'), JSON.stringify(legacy));
  const entries = Array.from({ length: 21 }, (_, index) => ({
    updated: true, code: 'UPDATED', source: 'llm', conversationId: `session-${index}`,
    updatedAt: new Date(Date.UTC(2026, 10, 2, 0, 0, index)).toISOString(),
  }));
  await store.saveWorkerStatus(entries[0]);
  assert.deepEqual(store.getWorkerStatus(), { ...entries[0], recent: [entries[0], legacy] });
  for (const entry of entries.slice(1)) await store.saveWorkerStatus(entry);
  assert.deepEqual(store.getWorkerStatus(), { ...entries.at(-1), recent: entries.slice(-20).reverse() });
});

test('observing a manual annotation pins a generated title and allows native summaries', () => {
  const record = { generatedTitle: '🐛 Fix｜Caching', lockedByUser: false };
  const manuallyEdited = { title: 'My name', annotationTitle: 'My name', nativeTitle: 'Native summary' };
  const native = { title: 'Native summary', annotationTitle: '', nativeTitle: 'Native summary' };
  assert.equal(observeTitle(record, manuallyEdited, DEFAULT_SETTINGS).lockedByUser, true);
  assert.equal(observeTitle(record, native, DEFAULT_SETTINGS).lockedByUser, false);
  const explicitlyRestored = { ...native, annotationTitle: native.nativeTitle };
  assert.equal(observeTitle(record, explicitlyRestored, DEFAULT_SETTINGS).lockedByUser, true);
  assert.equal(observeTitle(undefined, explicitlyRestored, DEFAULT_SETTINGS), undefined);
  assert.equal(observeTitle({ autoTitlePending: true }, explicitlyRestored, DEFAULT_SETTINGS).lockedByUser, false);
  assert.equal(observeTitle({ ...record, acknowledgedTitle: native.title }, explicitlyRestored, DEFAULT_SETTINGS).lockedByUser, false);
  assert.equal(observeTitle(record, manuallyEdited, { ...DEFAULT_SETTINGS, lockUserEditedTitle: false }).lockedByUser, false);
  assert.equal(observeTitle({ ...record, acknowledgedTitle: 'My name' }, manuallyEdited, DEFAULT_SETTINGS).lockedByUser, false);
  assert.equal(observeTitle({ ...record, lockedByUser: true }, native, DEFAULT_SETTINGS).lockedByUser, true);
});

test('recovers a dead writer even when its stale reaper was left behind', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-reap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = new Date(Date.now() - 6000);
  for (const filename of ['write.lock', 'write.lock.reap']) {
    const path = join(dir, filename);
    writeFileSync(path, '2147483647');
    utimesSync(path, old, old);
  }
  const store = createStore(dir);
  assert.equal((await store.updateSettings({ autoTitle: false })).autoTitle, false);
  assert.equal(existsSync(join(dir, 'write.lock.reap')), false);
  assert.equal(existsSync(join(dir, 'write.lock')), false);
});
