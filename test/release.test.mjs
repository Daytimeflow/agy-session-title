import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { minimalEnv, mockCli, nodePath, windows } from './platform-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const marker = '.agy-session-title-install-copy';
const env = { ...minimalEnv, LC_ALL: 'C' };

async function fixture(t) {
  const scratch = await mkdtemp(join(tmpdir(), 'agy-release-test-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  return scratch;
}

test('uninstall requires a marked copy or a symlink to the plugin and protects source directories', { skip: windows }, async t => {
  const scratch = await fixture(t);
  const home = join(scratch, 'home');
  const shellEnv = { ...env, HOME: home };
  const install = (destination, ...args) => execute('/bin/bash', [
    join(root, 'scripts/install.sh'), '--dir', destination, ...args,
  ], { env: shellEnv });
  const uninstall = (destination, ...args) => execute('/bin/bash', [
    join(root, 'scripts/uninstall.sh'), '--dir', destination, ...args,
  ], { env: shellEnv });

  const state = join(home, '.gemini/antigravity/plugin_data/agy-session-title');
  await mkdir(state, { recursive: true });
  await writeFile(join(state, 'state.json'), '{}');
  const copy = join(scratch, 'installed copy');
  await install(copy);
  assert.equal((await readFile(join(copy, marker), 'utf8')).trim(), 'manual');
  for (const doc of ['README.md', 'README.zh-CN.md']) {
    assert.equal(await readFile(join(copy, doc), 'utf8'), await readFile(join(root, doc), 'utf8'));
  }
  await assert.rejects(stat(join(copy, 'README.en.md')), { code: 'ENOENT' });
  await uninstall(copy);
  await assert.rejects(stat(copy), { code: 'ENOENT' });
  assert.equal(await readFile(join(state, 'state.json'), 'utf8'), '{}');

  const link = join(scratch, 'installed link');
  await install(link, '--symlink');
  await uninstall(link);
  await assert.rejects(stat(link), { code: 'ENOENT' });
  assert.equal((await stat(join(root, 'src'))).isDirectory(), true);

  for (const kind of ['unmarked', 'marker-link', '.git', 'src']) {
    const destination = join(scratch, 'protected-' + kind);
    await mkdir(destination);
    await cp(join(root, 'plugin.json'), join(destination, 'plugin.json'));
    if (kind === '.git' || kind === 'src') {
      await writeFile(join(destination, marker), 'manual\n');
      if (kind === '.git') await writeFile(join(destination, '.git'), 'gitdir: elsewhere\n');
      else await mkdir(join(destination, 'src'));
    } else if (kind === 'marker-link') {
      await symlink(join(state, 'state.json'), join(destination, marker));
    }
    await assert.rejects(uninstall(destination, '--purge-data'), error => error.code === 1
      && /without the installer marker|containing \.git or src/.test(error.stderr));
    assert.equal(JSON.parse(await readFile(join(destination, 'plugin.json'))).name, 'agy-session-title');
    assert.equal(await readFile(join(state, 'state.json'), 'utf8'), '{}');
  }
  const unrelated = join(scratch, 'unrelated link');
  await symlink(home, unrelated);
  await assert.rejects(uninstall(unrelated), error => error.code === 1 && /Cannot identify/.test(error.stderr));
});

test('release tar has neutral owner names and IDs, skips AppleDouble files, and matches its checksum', async t => {
  const scratch = await fixture(t);
  const files = [
    'dist', 'bin', 'rules', 'skills', 'assets', 'scripts', 'README.md', 'README.zh-CN.md',
    'package.json', 'plugin.json', 'hooks.json', 'mcp_config.json', 'LICENSE',
  ];
  await Promise.all(files.map(file => cp(join(root, file), join(scratch, file), { recursive: true })));
  await writeFile(join(scratch, 'dist', '._app.html'), 'fixture hostname');
  await execute(process.execPath, [join(scratch, 'scripts/package-release.mjs')], { env: { ...process.env, LC_ALL: 'C' }, windowsHide: true });
  const { version } = JSON.parse(await readFile(join(scratch, 'plugin.json')));
  const name = 'agy-session-title-v' + version + '.tar.gz';
  const archive = join(scratch, 'release', name);
  const tar = windows ? 'tar.exe' : 'tar';
  const options = { env: { ...process.env, LC_ALL: 'C' }, windowsHide: true };
  const tarVersion = (await execute(tar, ['--version'], options)).stdout;
  const gnu = tarVersion.includes('GNU tar');
  const list = async (...flags) => (await execute(tar, [...flags, '-tzvf', archive], options)).stdout.trim().split(/\r?\n/);
  const entries = await list();
  const zip = join(scratch, 'release', name.replace('.tar.gz', '.zip'));
  const zipEntries = (await (gnu ? execute('unzip', ['-Z1', zip], options) : execute(tar, ['-tf', zip], options)))
    .stdout.trim().split(/\r?\n/);
  for (const file of ['plugin.json', 'README.md', 'README.zh-CN.md', 'scripts/install.ps1', 'scripts/uninstall.ps1',
    'bin/node-runtime.mjs', 'bin/session-title-mcp.mjs', 'bin/session-title-hook.mjs']) {
    assert.ok(entries.some(line => line.endsWith(' ' + file)), `Missing ${file} from tar`);
    assert.ok(zipEntries.includes(file), `Missing ${file} from zip`);
  }
  assert.ok(entries.every(line => !line.endsWith(' README.en.md')));
  for (const line of entries) {
    const fields = line.trim().split(/\s+/);
    assert.doesNotMatch(line, /(?:^|[\s/])\._/);
    if (gnu) assert.equal(fields[1], 'root/wheel');
    else assert.deepEqual(fields.slice(2, 4), ['root', 'wheel']);
  }
  for (const line of await list('--numeric-owner')) {
    const fields = line.trim().split(/\s+/);
    if (gnu) assert.equal(fields[1], '0/0');
    else assert.deepEqual(fields.slice(2, 4), ['0', '0']);
  }
  const checksum = createHash('sha256').update(await readFile(archive)).digest('hex');
  assert.equal(await readFile(archive + '.sha256', 'utf8'), checksum + '  ' + name + '\n');
});

const powershells = windows ? ['powershell.exe', 'pwsh.exe'] : [process.env.AGY_TEST_PWSH || 'pwsh'];
for (const shell of powershells) {
  test(`PowerShell copy, link, data retention and safe removal (${shell.split(/[\\/]/).at(-1)})`, async t => {
    const scratch = await fixture(t);
    let executable;
    try {
      const { stdout } = await execute(shell, ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id $PID).Path'], { cwd: scratch, windowsHide: true });
      executable = stdout.trim();
    } catch (error) {
      if (error.code === 'ENOENT' && shell !== 'powershell.exe' && !process.env.AGY_TEST_PWSH) return t.skip('PowerShell executable unavailable');
      throw error;
    }
    const home = join(scratch, 'test profile');
    const storeDir = surface => join(home, '.gemini', surface, 'plugin_data', 'agy-session-title');
    const app = storeDir('antigravity');
    const cli = storeDir('antigravity-cli');
    const custom = join(scratch, 'custom data');
    for (const data of [app, cli, custom]) {
      await mkdir(data, { recursive: true });
      await writeFile(join(data, 'state.json'), '{}');
    }
    const shellEnv = { ...process.env, ...minimalEnv, PATH: nodePath, USERPROFILE: home, HOME: home, PLUGIN_DATA: custom };
    const run = (script, args, extraEnv) => execute(executable, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', script), ...args,
    ], { cwd: scratch, env: { ...shellEnv, ...extraEnv }, windowsHide: true });
    const install = (...args) => run('install.ps1', args);
    const uninstall = (...args) => run('uninstall.ps1', args);

    assert.match((await install('-Help')).stdout, /-Rebuild/);
    assert.match((await uninstall('-Help')).stdout, /-PurgeData/);
    const copy = join(scratch, 'installed copy');
    await install('-Dir', copy); // PATH contains Node but no npm is needed by the bundle.
    assert.equal((await readFile(join(copy, marker), 'utf8')).trim(), 'manual');
    assert.equal(JSON.parse(await readFile(join(copy, 'plugin.json'))).name, 'agy-session-title');
    await assert.rejects(stat(join(copy, 'src')), { code: 'ENOENT' });
    await assert.rejects(install('-Dir', copy), /destination already exists/);
    await uninstall('-Dir', copy);
    assert.equal(await readFile(join(app, 'state.json'), 'utf8'), '{}');
    assert.equal(await readFile(join(cli, 'state.json'), 'utf8'), '{}');
    await assert.rejects(stat(copy), { code: 'ENOENT' });

    const link = join(scratch, 'installed link');
    await install('-Dir', link, '-Symlink');
    await uninstall('-Dir', link);
    await assert.rejects(stat(link), { code: 'ENOENT' });
    assert.ok((await stat(join(root, 'src'))).isDirectory());
    await assert.rejects(uninstall('-Dir', root, '-PurgeData'), /containing \.git or src/);
    const unmarked = join(scratch, 'unmarked');
    await mkdir(unmarked);
    await cp(join(root, 'plugin.json'), join(unmarked, 'plugin.json'));
    await assert.rejects(uninstall('-Dir', unmarked, '-PurgeData'), /without the installer marker/);
    assert.equal(await readFile(join(cli, 'state.json'), 'utf8'), '{}');

    const toolDir = join(scratch, 'mock CLI');
    const calls = join(scratch, 'agy calls');
    await mkdir(toolDir);
    await mockCli(toolDir, 'agy', `
      if (!readFileSync('plugin.json') || readFileSync('.agy-session-title-install-copy', 'utf8').trim() !== 'agy') process.exit(2);
      appendFileSync(process.env.AGY_TEST_CALLS, JSON.stringify(process.argv.slice(2)) + '\\n');
    `);
    await run('install.ps1', [], { PATH: [toolDir, nodePath].join(delimiter), AGY_TEST_CALLS: calls });
    assert.deepEqual((await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse), [
      ['plugin', 'validate', '.', '--strict'], ['plugin', 'install', '.'],
    ]);
    await uninstall('-Dir', copy, '-PurgeData');
    for (const data of [app, cli]) await assert.rejects(stat(data), { code: 'ENOENT' });
    assert.equal(await readFile(join(custom, 'state.json'), 'utf8'), '{}');
  });
}
