import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

function fixture(t, settings, { holdWorker = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hook-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const data = join(dir, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'settings.json'), JSON.stringify(settings));
  writeFileSync(join(dir, 'hook.mjs'), readFileSync(new URL('../dist/hook.mjs', import.meta.url)));
  writeFileSync(join(dir, 'worker.mjs'), `
    import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    let input = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
    appendFileSync(new URL('./starts', import.meta.url), input + '\\n');
    if (${holdWorker}) {
      const gate = new URL('./finish-worker', import.meta.url);
      for (let attempt = 0; attempt < 240 && !existsSync(gate); attempt += 1) await delay(25);
      if (!existsSync(gate)) process.exit(1);
    } else {
      await delay(550);
    }
    writeFileSync(new URL('./marker', import.meta.url), JSON.stringify({
      guard: process.env.AGY_SESSION_TITLE_HOOK, event: JSON.parse(input), args: process.argv.slice(2),
    }));
  `);
  function launch(env = {}, payload, args = []) {
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const child = spawn(process.execPath, [join(dir, 'hook.mjs'), ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, AGY_SESSION_TITLE_HOOK: '', PLUGIN_DATA: data, ...env },
      });
      let stdout = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stdin.on('error', () => {});
      if (payload !== undefined) child.stdin.end(JSON.stringify(payload));
      child.on('error', reject);
      child.on('close', code => {
        child.stdin.destroy();
        resolve({ code, stdout, elapsed: performance.now() - started });
      });
    });
  }
  return { data, marker: join(dir, 'marker'), starts: join(dir, 'starts'), launch,
    finishWorker: () => writeFileSync(join(dir, 'finish-worker'), '') };
}

const event = { conversationId: 'session-a', transcriptPath: '/tmp/transcript.jsonl', lastUserInput: 'Fix login' };
const hostBridge = { ANTIGRAVITY_LS_ADDRESS: 'http://127.0.0.1:1234', ANTIGRAVITY_CSRF_TOKEN: ['fixture', 'token'].join('-') };

async function waitForFile(path) {
  for (let elapsed = 0; elapsed < 1800 && !existsSync(path); elapsed += 25) await delay(25);
  return JSON.parse(readFileSync(path, 'utf8'));
}

test('default and recursion fast paths exit with stdin still open', { timeout: 2500 }, async t => {
  const zero = fixture(t, { mode: 'zero-config' });
  const recursion = fixture(t, { mode: 'background' });
  for (const result of await Promise.all([zero.launch(), recursion.launch({ AGY_SESSION_TITLE_HOOK: '1' })])) {
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '{}\n');
  }
  assert.equal(existsSync(zero.marker), false);
  assert.equal(existsSync(recursion.marker), false);
});

test('background Stop returns before the detached worker finishes and injects the recursion guard', { timeout: 4000 }, async t => {
  const f = fixture(t, { mode: 'background' }, { holdWorker: true });
  const result = await f.launch({}, event);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, '{}\n');
  t.diagnostic(`Hook process round trip including Node startup: ${result.elapsed.toFixed(1)} ms`);
  assert.equal(existsSync(f.marker), false);
  f.finishWorker();
  assert.deepEqual(await waitForFile(f.marker), { guard: '1', event, args: [] });
});

test('busy Stop dispatches an initial /goal title and defers tracked live and historical retitles', async t => {
  const f = fixture(t, { mode: 'background', dynamicRetitle: true, dynamicHistoryRetitle: true });
  const tasks = { ...event, lastUserInput: '/goal Fix login' };
  const flags = { continuationActive: true, fullyIdle: false };
  const statePath = join(f.data, 'state.json');
  writeFileSync(statePath, JSON.stringify({ conversations: {
    live: { generatedTitle: '🐛 Fix｜Login' }, old: { generatedTitle: '🐛 Fix｜Login', historical: true },
  }, backups: [] }));
  for (const conversationId of ['live', 'old']) {
    for (const busy of [flags, { continuation_active: true }, { fully_idle: false }]) {
      assert.equal((await f.launch({}, { ...tasks, conversationId, ...busy })).stdout, '{}\n');
    }
  }
  assert.equal((await f.launch({}, { ...tasks, ...flags })).stdout, '{}\n');
  assert.deepEqual((await waitForFile(f.marker)).event, { ...tasks, fullyIdle: false });
  assert.equal(readFileSync(f.starts, 'utf8').trim().split('\n').length, 1);
});

test('large state preserves locks and generated-title guards in both hooks', async t => {
  const f = fixture(t, { mode: 'background' });
  const conversations = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [
    `historical-${i}`, { generatedTitle: '🐛 Fix｜' + 'x'.repeat(60), originalTitle: 'x'.repeat(200) },
  ]));
  conversations.locked = { lockedByUser: true };
  conversations.named = { generatedTitle: '🐛 Fix｜Login' };
  const state = JSON.stringify({ conversations, backups: [] });
  assert.ok(Buffer.byteLength(state) > 128 * 1024);
  t.diagnostic(`State size: ${Buffer.byteLength(state)} bytes, ${Object.keys(conversations).length} sessions`);
  writeFileSync(join(f.data, 'state.json'), state);
  await Promise.all(['locked', 'named'].flatMap(conversationId => [
    f.launch({}, { ...event, conversationId }),
    f.launch(hostBridge, { ...event, conversationId }, ['--pre']),
  ]));
  assert.equal((await f.launch({}, event)).stdout, '{}\n');
  assert.equal((await waitForFile(f.marker)).event.conversationId, event.conversationId);
  assert.equal(readFileSync(f.starts, 'utf8').trim().split('\n').length, 1);
  assert.equal(existsSync(join(f.data, 'first-title-attempts.json')), false);
});

test('PreInvocation dispatches one detached initial worker and does not wait for its result', { timeout: 4000 }, async t => {
  const f = fixture(t, { mode: 'background' }, { holdWorker: true });
  const payload = { ...event, lastUserInput: '/plan Fix login' };
  const invoke = () => f.launch(hostBridge, payload, ['--pre']);
  const outcomes = await Promise.all([invoke(), invoke(), invoke(), invoke()]);
  assert.ok(outcomes.every(result => result.code === 0 && result.stdout === '{}\n'));
  t.diagnostic(`Concurrent PreInvocation round trips: ${outcomes.map(result => result.elapsed.toFixed(1)).join(', ')} ms`);
  assert.equal(existsSync(f.marker), false);
  f.finishWorker();
  assert.deepEqual((await waitForFile(f.marker)).event, { ...payload, firstOnly: true });
  await invoke();
  assert.equal(readFileSync(f.starts, 'utf8').trim().split('\n').length, 1);
});

test('PreInvocation never dispatches in zero-config, disabled or auto-title-off modes', async t => {
  const fixtures = [
    fixture(t, { mode: 'zero-config', autoTitle: true, dynamicHistoryRetitle: true }),
    fixture(t, { mode: 'background', enabled: false }),
    fixture(t, { mode: 'background', autoTitle: false, dynamicHistoryRetitle: true }),
  ];
  for (const f of fixtures) assert.equal((await f.launch(hostBridge, event, ['--pre'])).stdout, '{}\n');
  await delay(100);
  for (const f of fixtures) assert.equal(existsSync(f.starts), false);
});

test('both hooks reject nested events and Stop rejects error, canceled and over-limit events', async t => {
  const f = fixture(t, { mode: 'background' });
  for (const flags of [{ parentConversationId: 'parent' }, { nesting_depth: 1 }, { metadata: { nestingDepth: 2 } }]) {
    assert.equal((await f.launch({}, { ...event, ...flags })).stdout, '{}\n');
    assert.equal((await f.launch(hostBridge, { ...event, ...flags }, ['--pre'])).stdout, '{}\n');
  }
  for (const flags of [{ terminationReason: 'eRrOr' }, { termination_reason: 'USER_CANCELED' }, { lastUserInput: '题'.repeat(90_000) }]) {
    assert.equal((await f.launch({}, { ...event, ...flags })).stdout, '{}\n');
  }
  await delay(100);
  assert.equal(existsSync(f.starts), false);
  assert.equal(existsSync(join(f.data, 'first-title-attempts.json')), false);
});

test('Stop ignores control-only input without starting a background worker', { timeout: 4000 }, async t => {
  const f = fixture(t, { mode: 'background', dynamicRetitle: true });
  writeFileSync(join(f.data, 'state.json'), JSON.stringify({ conversations: { 'session-a': { generatedTitle: 'Tracked' } }, backups: [] }));
  for (const lastUserInput of ['<USER_REQUEST>\n/compact \n</USER_REQUEST>', '/clear', '/goal', '/plan /review']) {
    const result = await f.launch({}, { ...event, lastUserInput });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '{}\n');
  }
  await delay(650);
  assert.equal(existsSync(f.marker), false);
});

test('Stop forwards a historical retitle with the live-only switch off', { timeout: 2500 }, async t => {
  const f = fixture(t, { mode: 'background', autoTitle: false, dynamicRetitle: false, dynamicHistoryRetitle: true });
  writeFileSync(join(f.data, 'state.json'), JSON.stringify({
    conversations: { 'session-a': { generatedTitle: 'Tracked', historical: true } }, backups: [],
  }));
  const payload = { ...event, lastUserInput: '题'.repeat(50_000) };
  assert.equal((await f.launch({}, payload)).stdout, '{}\n');
  for (let elapsed = 0; elapsed < 1600 && !existsSync(f.marker); elapsed += 40) await delay(40);
  assert.deepEqual(JSON.parse(readFileSync(f.marker)), { guard: '1', event: payload, args: [] });
});

test('the POSIX compatibility hook acknowledges Stop without waiting for Node startup', { timeout: 5000, skip: process.platform === 'win32' }, async t => {
  const f = fixture(t, { mode: 'background' });
  const plugin = join(f.data, 'plugin');
  const dist = join(plugin, 'dist');
  mkdirSync(dist, { recursive: true });
  mkdirSync(join(plugin, 'bin'));
  writeFileSync(join(plugin, 'bin', 'find-node.sh'), readFileSync(new URL('../bin/find-node.sh', import.meta.url)));
  writeFileSync(join(dist, 'hook.mjs'), readFileSync(new URL('../dist/hook.mjs', import.meta.url)));
  const marker = join(dist, 'finished');
  const gate = join(dist, 'allow-version-probe');
  writeFileSync(join(plugin, 'bin/node'), `#!/bin/bash
if [[ $1 == -v ]]; then
  for ((i = 0; i < 80; i++)); do
    [[ ! -f $PROBE_GATE ]] || break
    sleep .01
  done
  [[ -f $PROBE_GATE ]] || exit 1
  printf 'ready\n' > "$PROBE_GATE.used"
fi
exec "$REAL_NODE" "$@"
`, { mode: 0o755 });
  writeFileSync(join(dist, 'worker.mjs'), `
    import { writeFileSync } from 'node:fs';
    await new Promise(resolve => setTimeout(resolve, 400));
    writeFileSync(new URL('./finished', import.meta.url), process.env.AGY_SESSION_TITLE_HOOK);
  `);
  const script = fileURLToPath(new URL('../bin/session-title-stop.sh', import.meta.url));
  const started = performance.now();
  const outcome = await new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', [script], { env: { ...process.env, AGY_SESSION_TITLE_HOOK: '',
      PATH: `${join(plugin, 'bin')}:${process.env.PATH}`, PROBE_GATE: gate, REAL_NODE: process.execPath,
      PLUGIN_DATA: f.data, PLUGIN_ROOT: plugin }, stdio: ['pipe', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', chunk => { text += chunk; });
    child.stdin.end(JSON.stringify(event));
    child.on('error', reject);
    child.on('close', code => resolve({ code, text }));
  });
  const elapsed = performance.now() - started;
  assert.deepEqual(outcome, { code: 0, text: '{}\n' });
  t.diagnostic(`Registered Stop command process round trip: ${elapsed.toFixed(1)} ms`);
  assert.equal(existsSync(marker), false);
  writeFileSync(gate, '');
  for (let elapsed = 0; elapsed < 4000 && !existsSync(marker); elapsed += 40) await delay(40);
  assert.equal(readFileSync(marker, 'utf8'), '1');
  assert.equal(readFileSync(gate + '.used', 'utf8'), 'ready\n');
});

test('Stop with host credentials refreshes the bridge asynchronously even in zero-config mode', { timeout: 2500 }, async t => {
  const fixtureCsrf = ['test', 'token'].join('-');
  const f = fixture(t, { mode: 'zero-config' });
  const dir = join(f.data, '..');
  writeFileSync(join(dir, 'cli.mjs'), `import { writeFileSync } from 'node:fs';
    writeFileSync(new URL('./bridge-marker', import.meta.url), JSON.stringify(process.argv.slice(2)));`);
  const result = await f.launch({ ANTIGRAVITY_LS_ADDRESS: 'http://127.0.0.1:1234', ANTIGRAVITY_CSRF_TOKEN: fixtureCsrf });
  assert.equal(result.stdout, '{}\n');
  const marker = join(dir, 'bridge-marker');
  for (let elapsed = 0; elapsed < 1600 && !existsSync(marker); elapsed += 40) await delay(40);
  assert.deepEqual(JSON.parse(readFileSync(marker)), ['--cache-ls']);
});
