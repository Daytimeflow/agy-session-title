import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const load = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
const { name, version } = load('plugin.json');
if (name !== 'agy-session-title' || !/^\d+\.\d+\.\d+$/.test(version) || version !== load('package.json').version) {
  throw new Error('Check the matching plugin and package release versions.');
}

for (const bundle of ['app.html', 'cli.mjs', 'hook.mjs', 'server.mjs', 'worker.mjs']) {
  if (!existsSync(join(root, 'dist', bundle))) throw new Error(`Missing dist/${bundle}. Run npm run build first.`);
}
const files = [
  'dist', 'plugin.json', 'hooks.json', 'mcp_config.json', 'bin', 'assets/logo.svg',
  'assets/hero-promo-zh.png', 'assets/hero-promo.png', 'assets/monitor-panel.png', 'assets/monitor-panel-zh.png', 'rules', 'skills',
  'scripts/install.sh', 'scripts/uninstall.sh', 'scripts/install.ps1', 'scripts/uninstall.ps1', 'LICENSE', 'README.md', 'README.zh-CN.md',
  ...['CHANGELOG.md'].filter(path => existsSync(join(root, path))),
];
const release = join(root, 'release');
mkdirSync(release, { recursive: true });
const stage = mkdtempSync(join(release, '.package-'));
try {
  const content = join(stage, 'content');
  for (const file of files) {
    const target = join(content, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(root, file), target, {
      recursive: true,
      filter: source => {
        if (basename(source).startsWith('.')) return false;
        const info = lstatSync(source);
        if (!info.isFile() && !info.isDirectory()) throw new Error(`Unsupported release entry: ${source}`);
        return true;
      },
    });
  }
  for (const file of ['bin/find-node.sh', 'bin/session-title-mcp.sh', 'bin/session-title-pre.sh',
    'bin/session-title-stop.sh', 'bin/agy-title-cli.mjs', 'scripts/install.sh', 'scripts/uninstall.sh']) {
    chmodSync(join(content, file), 0o755);
  }

  const entries = readdirSync(content).sort();
  const prefix = `${name}-v${version}`;
  const windows = process.platform === 'win32';
  const tar = windows ? 'tar.exe' : 'tar';
  let tarVersion;
  try { tarVersion = execFileSync(tar, ['--version'], { encoding: 'utf8', windowsHide: true }); }
  catch (error) {
    if (error.code !== 'ENOENT' || !windows) throw error;
    throw new Error('Windows packaging requires tar.exe (BSD tar), included in current Windows 10/11 releases.');
  }
  const tarOwnerArgs = tarVersion.includes('bsdtar')
    ? ['--no-xattrs', '--no-mac-metadata', '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'wheel']
    : tarVersion.includes('GNU tar') ? ['--no-xattrs', '--owner=root:0', '--group=wheel:0'] : undefined;
  if (!tarOwnerArgs) throw new Error('Packaging requires BSD tar or GNU tar to normalize archive ownership.');
  const archives = [
    windows ? [tar, ['--format', 'zip', '-cf'], `${prefix}.zip`] : ['zip', ['-q', '-X', '-r'], `${prefix}.zip`],
    [tar, [...tarOwnerArgs, '-czf'], `${prefix}.tar.gz`],
  ];
  const results = [];
  for (const [command, args, filename] of archives) {
    const output = join(stage, filename);
    execFileSync(command, [...args, output, ...entries], {
      cwd: content, env: { ...process.env, COPYFILE_DISABLE: '1' }, stdio: 'inherit', windowsHide: true,
    });
    const digest = createHash('sha256').update(readFileSync(output)).digest('hex');
    writeFileSync(output + '.sha256', `${digest}  ${filename}\n`);
    results.push(filename, filename + '.sha256');
  }
  for (const filename of results) {
    renameSync(join(stage, filename), join(release, filename));
    console.log(`release/${filename}`);
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
