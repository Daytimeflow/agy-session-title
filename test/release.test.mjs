import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const marker = '.agy-session-title-install-copy';
const env = { PATH: dirname(process.execPath) + ':/usr/bin:/bin', LC_ALL: 'C' };

async function fixture(t) {
  const scratch = await mkdtemp(join(tmpdir(), 'agy-release-test-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  return scratch;
}

test('uninstall requires a marked copy or a symlink to the plugin and protects source directories', async t => {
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
  await execute(process.execPath, [join(scratch, 'scripts/package-release.mjs')], { env });
  const { version } = JSON.parse(await readFile(join(scratch, 'plugin.json')));
  const name = 'agy-session-title-v' + version + '.tar.gz';
  const archive = join(scratch, 'release', name);
  const tarVersion = (await execute('tar', ['--version'], { env })).stdout;
  const gnu = tarVersion.includes('GNU tar');
  const list = async (...flags) => (await execute('tar', [...flags, '-tzvf', archive], { env })).stdout.trim().split('\n');
  const entries = await list();
  for (const file of ['plugin.json', 'README.md', 'README.zh-CN.md']) {
    assert.ok(entries.some(line => line.endsWith(' ' + file)), `Missing ${file}`);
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
