import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { findNode, nodeCandidates } from '../bin/node-runtime.mjs';
import { cacheBridgeCommand } from '../src/bridge-command.mjs';
import { isMain } from '../src/entry.mjs';
import { findProviderExecutable, providerInvocation, providerSearchDirs } from '../src/core/provider.mjs';
import { execHost, minimalEnv, windows } from './platform-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const win = String.raw;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agy cross-platform '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Windows CLI discovery honors Path, PATHEXT and native fallback locations', () => {
  const env = {
    Path: win`"C:\A & B\bin";;relative;.;C:relative;\relative;D:\portable`,
    USERPROFILE: win`C:\Users\Example`, LOCALAPPDATA: win`C:\Users\Example\AppData\Local`,
    APPDATA: win`C:\Users\Example\AppData\Roaming`, PATHEXT: '.COM;.CMD;.EXE;.BAT',
  };
  const dirs = providerSearchDirs(env, 'win32');
  assert.deepEqual(dirs.slice(0, 3), [win`C:\A & B\bin`, win`D:\portable`, win`C:\Users\Example\.local\bin`]);
  assert.ok(dirs.includes(win`C:\Users\Example\AppData\Local\Programs\OpenAI\Codex\bin`));
  assert.ok(dirs.includes(win`C:\Users\Example\AppData\Roaming\npm`));
  const found = new Set([win`D:\portable\codex.exe`, win`D:\portable\codex.cmd`, win`C:\A & B\bin\agy.exe`]);
  const find = name => findProviderExecutable(name, dirs, env, 'win32', file => found.has(file));
  assert.equal(find('codex'), win`D:\portable\codex.cmd`);
  assert.equal(find('agy'), win`C:\A & B\bin\agy.exe`);
  assert.equal(find('dsh'), undefined);
  assert.deepEqual(providerInvocation(find('agy'), ['models'], env, { platform: 'win32' }), [find('agy'), ['models']]);
});

test('Windows cmd bridge quotes literal paths and handles variable expansion characters', async t => {
  assert.equal(cacheBridgeCommand(win`C:\My & Apps\a's.mjs`, win`D:\My (Data)`, 'win32'),
    win`node "C:\My & Apps\a's.mjs" --cache-ls --data-dir "D:\My (Data)"`);
  const dir = await fixture(t);
  const paths = [join(dir, "my & (app)'s.mjs"), join(dir, 'my %PATH% !tag!.mjs')];
  for (const cli of paths) {
    const data = join(dir, 'title & history');
    await writeFile(cli, 'console.log(JSON.stringify(process.argv.slice(2)));');
    const command = cacheBridgeCommand(cli, data);
    const { stdout } = await execHost(command, { env: minimalEnv });
    assert.deepEqual(JSON.parse(stdout), ['--cache-ls', '--data-dir', data]);
  }
  assert.match(cacheBridgeCommand(win`C:\%PATH%\test.mjs`, 'D:\\data!', 'win32'), /^node -e /);
});

test('Windows batch uses a controlled command shell only for literal arguments', { skip: !windows }, async t => {
  const dir = await fixture(t);
  const file = join(dir, 'tool & mock.cmd');
  await writeFile(file, '@echo off\r\necho %~1\r\n');
  const [command, args, options] = providerInvocation(file, ['a safe value'], process.env);
  const { stdout } = await execute(command, args, { ...options, windowsHide: true });
  assert.equal(stdout.trim(), 'a safe value');
  assert.throws(() => providerInvocation(file, ['a & b'], process.env), { code: 'PROVIDER_UNCONFIGURED' });
  assert.throws(() => providerInvocation(file, ['literal'], process.env, { allowBatch: false }), { code: 'PROVIDER_UNCONFIGURED' });
});

test('runtime search ignores relative PATH, checks later Node and reports old versions', () => {
  const env = {
    Path: win`C:\old;;.;C:relative;"D:\Node with spaces"`,
    ProgramFiles: win`C:\Program Files`,
    NVM_SYMLINK: win`C:\nvm-link`,
    LOCALAPPDATA: win`C:\Users\Test\AppData\Local`,
    FNM_DIR: win`C:\fnm`, VOLTA_HOME: win`C:\volta`,
  };
  const candidates = nodeCandidates(env, 'win32', win`C:\Users\Test`, dir => dir.endsWith('node-versions') ? ['v20.0.0', 'v22.11.0'] : []);
  assert.deepEqual(candidates.slice(0, 3), [win`C:\old\node.exe`, win`D:\Node with spaces\node.exe`, win`C:\Program Files\nodejs\node.exe`]);
  for (const location of [win`C:\nvm-link\node.exe`, win`C:\volta\bin\node.exe`,
    win`C:\Users\Test\AppData\Local\Volta\bin\node.exe`, win`C:\fnm\node-versions\v22.11.0\installation\node.exe`]) {
    assert.ok(candidates.includes(location));
  }
  const old = { version: '16.20.2', execPath: 'bootstrap', candidates };
  assert.equal(findNode({ ...old, probe: candidate => candidate === candidates[0] ? 'v20.19.0'
    : candidate === candidates[1] ? 'v22.23.5' : undefined }), candidates[1]);
  assert.throws(() => findNode({ ...old, probe: candidate => candidate === candidates[0] ? 'v20.19.0' : undefined }),
    /v16\.20\.2.*v20\.19\.0.*nodejs\.org/);
  assert.equal(findNode({ ...old, version: '22.23.5', probe: () => assert.fail('current runtime is supported') }), old.execPath);
});

test('old Node bootstrap relays args, stdin, stdout and exit status', async t => {
  const dir = await fixture(t);
  await mkdir(join(dir, 'bin'));
  await mkdir(join(dir, 'dist'));
  for (const name of ['node-runtime.mjs', 'session-title-mcp.mjs']) {
    await copyFile(join(root, 'bin', name), join(dir, 'bin', name));
  }
  await writeFile(join(dir, 'dist/server.mjs'), `
    export async function runServer() {
      let input = '';
      for await (const chunk of process.stdin) input += chunk;
      console.log(JSON.stringify({ input, args: process.argv.slice(2), major: Number(process.versions.node.split('.')[0]) }));
      process.exitCode = 17;
    }
  `);
  const driver = join(dir, 'old-node.mjs');
  await writeFile(driver, `
    import { pathToFileURL } from 'node:url';
    Object.defineProperty(process.versions, 'node', { value: '20.19.0' });
    Object.defineProperty(process, 'execPath', { value: 'old Node' });
    process.argv.splice(1, 1);
    await import(pathToFileURL(process.argv[1]).href);
  `);
  const entry = join(dir, 'bin/session-title-mcp.mjs');
  const run = execute(process.execPath, [driver, entry, '--data-dir=C:/A & B'], { env: minimalEnv, windowsHide: true });
  run.child.stdin.end('hello\n');
  await assert.rejects(run, error => {
    assert.equal(error.code, 17);
    const result = JSON.parse(error.stdout);
    assert.deepEqual(result, { args: ['--data-dir=C:/A & B'], input: 'hello\n', major: Number(process.versions.node.split('.')[0]) });
    return true;
  });
});

test('registered Node hooks acknowledge Stop independently of the background handler', async t => {
  const dir = await fixture(t);
  await mkdir(join(dir, 'bin'));
  await mkdir(join(dir, 'dist'));
  for (const name of ['node-runtime.mjs', 'session-title-hook.mjs']) {
    await copyFile(join(root, 'bin', name), join(dir, 'bin', name));
  }
  const data = join(dir, 'data');
  const marker = join(dir, 'marker');
  const gate = join(dir, 'gate');
  await mkdir(data);
  await writeFile(join(data, 'settings.json'), '{"mode":"background"}');
  await writeFile(join(dir, 'dist/hook.mjs'), `
    import { existsSync, writeFileSync } from 'node:fs';
    import { fileURLToPath } from 'node:url';
    import { setTimeout as delay } from 'node:timers/promises';
    export const runHook = async pre => ({ pre });
    if (process.argv[1] === fileURLToPath(import.meta.url)) {
      let input = '';
      for await (const chunk of process.stdin) input += chunk;
      for (let i = 0; i < 300 && !existsSync(process.env.GATE); i++) await delay(20);
      if (existsSync(process.env.GATE)) writeFileSync(process.env.MARKER, input);
    }
  `);
  const env = { ...minimalEnv, PLUGIN_DATA: data, GATE: gate, MARKER: marker };
  const hooks = JSON.parse(await readFile(join(root, 'hooks.json'), 'utf8'))['Session Title'];
  assert.equal(hooks.PreInvocation[0].timeout, 5);
  assert.equal(hooks.Stop[0].timeout, 15);
  const options = { cwd: dir, env, timeout: 5000 };
  const pre = execHost(hooks.PreInvocation[0].command, options);
  pre.child.stdin.end();
  assert.deepEqual(JSON.parse((await pre).stdout), { pre: true });
  const stop = execHost(hooks.Stop[0].command, options);
  const payload = JSON.stringify({ conversationId: 'session-a', lastUserInput: '确认中文输入' });
  stop.child.stdin.end(payload);
  assert.equal((await stop).stdout, '{}\n');
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  await writeFile(gate, '');
  for (let i = 0; i < 100; i++) {
    try { assert.equal(await readFile(marker, 'utf8'), payload); return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(30);
  }
  assert.fail('The detached hook did not receive stdin.');
});

test('Node CLI works from a linked plugin directory and handles Windows drive case', async t => {
  const dir = await fixture(t);
  const plugin = join(dir, 'my plugin');
  await symlink(root, plugin, windows ? 'junction' : 'dir');
  const { stdout } = await execute(process.execPath, [join(plugin, 'bin/agy-title-cli.mjs'), '--help'], { windowsHide: true, env: minimalEnv });
  assert.match(stdout, /--get-settings/);
  const original = fileURLToPath(import.meta.url);
  const entry = windows ? original.replace(/^[a-z]/i, char => char === char.toUpperCase() ? char.toLowerCase() : char.toUpperCase()) : original;
  assert.ok(isMain(import.meta.url, entry));
});
