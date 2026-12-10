import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import test from 'node:test';
import { minimalEnv, windows } from './platform-fixtures.mjs';
import { isMain } from '../src/entry.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agy-launch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function initialize(t, command, args) {
  const child = spawn(command, args, { env: minimalEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let stdout = '';
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const response = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`initialize timed out: ${stderr}`)), 5000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); reject(new Error(`early EOF (${code}): ${stderr}`)); });
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk;
      if (!stdout.includes('\n')) return;
      clearTimeout(timer);
      try { resolve(JSON.parse(stdout.split('\n')[0])); } catch (error) { reject(error); }
    });
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' },
  } }) + '\n');
  const message = await response;
  assert.equal(message.id, 1);
  assert.equal(message.result?.serverInfo?.name, 'agy-session-title');
  child.stdin.end();
}

test('entry comparison handles missing and unresolvable argv safely', () => {
  assert.equal(isMain(import.meta.url, ''), false);
  assert.equal(isMain(import.meta.url, join(root, 'missing-entry')), false);
});

test('MCP initializes through symlinked server and shell launcher in a minimal environment', { skip: windows }, async t => {
  const dir = await fixture(t);
  const server = join(dir, 'server.mjs');
  const launcher = join(dir, 'launcher.sh');
  const plugin = join(dir, 'plugin');
  await symlink(join(root, 'dist/server.mjs'), server);
  await symlink(join(root, 'bin/session-title-mcp.sh'), launcher);
  await symlink(root, plugin, 'dir');
  await initialize(t, process.execPath, [server, `--data-dir=${join(dir, 'direct-data')}`]);
  await initialize(t, '/bin/bash', [launcher, `--data-dir=${join(dir, 'link-data')}`]);
  await initialize(t, '/bin/bash', [join(plugin, 'bin/session-title-mcp.sh'), `--data-dir=${join(dir, 'plugin-data')}`]);
});

test('CLI and its wrapper run through individual symlinks', { skip: windows }, async t => {
  const dir = await fixture(t);
  for (const [name, target] of [['cli.mjs', 'dist/cli.mjs'], ['wrapper.mjs', 'bin/agy-title-cli.mjs']]) {
    const link = join(dir, name);
    await symlink(join(root, target), link);
    const { stdout } = await execute(process.execPath, [link, '--help'], { env: minimalEnv });
    assert.match(stdout, /--get-settings/);
  }
});

test('MCP uses Node from PATH ahead of system and version-manager installs', { skip: windows }, async t => {
  const dir = await fixture(t);
  await writeFile(join(dir, 'node'), '#!/bin/sh\nif [ "$1" = -v ]; then echo v22.1.0; else printf "%s\\n" "$@"; fi\n', { mode: 0o755 });
  const { stdout } = await execute('/bin/bash', [join(root, 'bin/session-title-mcp.sh'), '--passed-arg'], {
    env: { PATH: `${dir}:/usr/bin:/bin`, PLUGIN_ROOT: join(root, '.') },
  });
  assert.deepEqual(stdout.trim().split('\n'), [join(root, 'dist/server.mjs'), '--passed-arg']);
});

test('Node discovery skips older PATH versions and explains a missing compatible runtime', { skip: windows }, async t => {
  const dir = await fixture(t);
  const old = join(dir, 'old');
  const later = join(dir, 'later');
  const volta = join(dir, '.volta/bin');
  const finder = join(dir, 'find-node.sh');
  // Isolate fixed system locations so the result is independent of the test machine.
  const source = await readFile(join(root, 'bin/find-node.sh'), 'utf8');
  await writeFile(finder, source.replace('/opt/homebrew/bin /usr/local/bin', '"$HOME/system1" "$HOME/system2"'));
  for (const [path, version] of [[old, 'v20.19.0'], [later, 'v22.0.0'], [volta, 'v24.2.1']]) {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'node'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  }
  const find = PATH => execute('/bin/bash', ['-c', 'source "$1"; find_node && printf "%s\\n" "$node_binary"', 'test', finder],
    { cwd: dir, env: { PATH, HOME: dir } });
  assert.equal((await find(`${old}:${later}`)).stdout.trim(), join(later, 'node'));
  const marker = join(dir, 'unexpected-node');
  const fake = '#!/bin/sh\nprintf probed >> "$PWD/unexpected-node"\necho v99.0.0\n';
  await writeFile(join(dir, 'node'), fake, { mode: 0o755 });
  await mkdir(join(dir, 'relative'));
  await writeFile(join(dir, 'relative/node'), fake, { mode: 0o755 });
  assert.equal((await find(':relative:.:' + later + ':')).stdout.trim(), join(later, 'node'));
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  assert.equal((await find(old)).stdout.trim(), join(volta, 'node'));
  await rm(join(volta, 'node'));
  for (const version of ['v22.2.0', 'v22.11.0', 'v20.0.0']) {
    const path = join(dir, '.nvm/versions/node', version, 'bin');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'node'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  }
  assert.equal((await find(old)).stdout.trim(), join(dir, '.nvm/versions/node/v22.11.0/bin/node'));
  await rm(join(dir, '.nvm'), { recursive: true });
  await assert.rejects(find(old), error => error.code === 1
    && /Node\.js 22 or newer/.test(error.stderr) && /v20\.19\.0/.test(error.stderr) && /Install Node\.js 22\+/.test(error.stderr));
  await assert.rejects(find(later + '-missing'), error => error.code === 1 && /No Node executable found/.test(error.stderr));
});

test('symlinked Stop launcher dispatches background hook without HOME or PLUGIN_ROOT', { skip: windows }, async t => {
  const dir = await fixture(t);
  const plugin = join(dir, 'actual-plugin');
  const script = join(plugin, 'bin/session-title-stop.sh');
  const data = join(dir, 'data');
  const marker = join(dir, 'marker');
  await mkdir(dirname(script), { recursive: true });
  await mkdir(join(plugin, 'dist'));
  await mkdir(data);
  await copyFile(join(root, 'bin/session-title-stop.sh'), script);
  await copyFile(join(root, 'bin/find-node.sh'), join(plugin, 'bin/find-node.sh'));
  await writeFile(join(plugin, 'dist/hook.mjs'), `import { writeFileSync } from 'node:fs';\nlet data = ''; for await (const chunk of process.stdin) data += chunk; writeFileSync(process.env.MARKER, data);\n`);
  await writeFile(join(data, 'settings.json'), '{"mode":"background"}');
  const link = join(dir, 'stop.sh');
  await symlink(script, link);
  const child = spawn('/bin/bash', [link], { cwd: dir, env: { ...minimalEnv, PLUGIN_DATA: data, MARKER: marker } });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stdin.end('{"conversationId":"test"}');
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  assert.equal(code, 0);
  assert.equal(stdout, '{}\n');
  let dispatched;
  for (let i = 0; i < 40; i++) {
    try { dispatched = await readFile(marker, 'utf8'); break; } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await delay(50);
    }
  }
  assert.deepEqual(JSON.parse(dispatched), { conversationId: 'test' });
});
