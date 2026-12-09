import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

function fixture(t, settings) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hook-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const data = join(dir, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'settings.json'), JSON.stringify(settings));
  writeFileSync(join(dir, 'hook.mjs'), readFileSync(new URL('../dist/hook.mjs', import.meta.url)));
  writeFileSync(join(dir, 'worker.mjs'), `
    import { writeFileSync } from 'node:fs';
    let input = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
    await new Promise(resolve => setTimeout(resolve, 550));
    writeFileSync(new URL('./marker', import.meta.url), JSON.stringify({
      guard: process.env.AGY_SESSION_TITLE_HOOK, event: JSON.parse(input), args: process.argv.slice(2),
    }));
  `);
  function launch(env = {}, payload) {
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const child = spawn(process.execPath, [join(dir, 'hook.mjs')], {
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
  return { data, marker: join(dir, 'marker'), launch };
}

const event = { conversationId: 'session-a', transcriptPath: '/tmp/transcript.jsonl', lastUserInput: 'Fix login' };

test('default and recursion fast paths exit without reading unfinished stdin', { timeout: 1000 }, async t => {
  const zero = fixture(t, { mode: 'zero-config' });
  const recursion = fixture(t, { mode: 'background' });
  for (const result of [await zero.launch(), await recursion.launch({ AGY_SESSION_TITLE_HOOK: '1' })]) {
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '{}\n');
    assert.ok(result.elapsed < 450);
  }
  assert.equal(existsSync(zero.marker), false);
  assert.equal(existsSync(recursion.marker), false);
});

test('background Stop returns before the detached worker finishes and injects the recursion guard', { timeout: 2500 }, async t => {
  const f = fixture(t, { mode: 'background' });
  const result = await f.launch({}, event);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, '{}\n');
  t.diagnostic(`Hook process round trip including Node startup: ${result.elapsed.toFixed(1)} ms`);
  assert.ok(result.elapsed < 450);
  assert.equal(existsSync(f.marker), false);
  for (let elapsed = 0; elapsed < 1600 && !existsSync(f.marker); elapsed += 40) await delay(40);
  assert.deepEqual(JSON.parse(readFileSync(f.marker)), { guard: '1', event, args: [] });
});

test('locked and continuation events never start a background worker', { timeout: 2000 }, async t => {
  const f = fixture(t, { mode: 'background' });
  writeFileSync(join(f.data, 'state.json'), JSON.stringify({ conversations: { 'session-a': { lockedByUser: true } } }));
  assert.equal((await f.launch({}, event)).stdout, '{}\n');
  assert.equal((await f.launch({}, { ...event, conversationId: 'session-b', continuationActive: true })).stdout, '{}\n');
  assert.equal((await f.launch({}, { ...event, conversationId: 'session-b', terminationReason: 'eRrOr' })).stdout, '{}\n');
  assert.equal((await f.launch({}, { ...event, conversationId: 'session-b', lastUserInput: '题'.repeat(90_000) })).stdout, '{}\n');
  await delay(650);
  assert.equal(existsSync(f.marker), false);
});

test('Stop ignores control-only input without starting a background worker', { timeout: 2000 }, async t => {
  const f = fixture(t, { mode: 'background', dynamicRetitle: true });
  writeFileSync(join(f.data, 'state.json'), JSON.stringify({ conversations: { 'session-a': { generatedTitle: 'Tracked' } } }));
  for (const lastUserInput of ['<USER_REQUEST>\n/compact \n</USER_REQUEST>', '/clear', '/plan /review']) {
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
    conversations: { 'session-a': { generatedTitle: 'Tracked', historical: true } },
  }));
  const payload = { ...event, lastUserInput: '题'.repeat(50_000) };
  assert.equal((await f.launch({}, payload)).stdout, '{}\n');
  for (let elapsed = 0; elapsed < 1600 && !existsSync(f.marker); elapsed += 40) await delay(40);
  assert.deepEqual(JSON.parse(readFileSync(f.marker)), { guard: '1', event: payload, args: [] });
});

test('the registered shell hook acknowledges Stop without waiting for Node startup', { timeout: 2500 }, async t => {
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
  for (let elapsed = 0; elapsed < 1600 && !existsSync(marker); elapsed += 40) await delay(40);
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
