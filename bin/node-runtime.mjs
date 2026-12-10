// These launchers also run under Node 16, before the bundled code can be loaded.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

export function pathEntries(value, platform = process.platform) {
  const path = platform === 'win32' ? win32 : posix;
  return (value || '').split(path.delimiter)
    .map(dir => platform === 'win32' ? dir.replace(/^"(.*)"$/, '$1') : dir)
    .filter(dir => path.isAbsolute(dir) && (platform !== 'win32' || /^[a-z]:|^[\\/]{2}/i.test(dir)));
}

export function withPath(env, value) {
  const childEnv = { ...env };
  for (const key of Object.keys(childEnv)) {
    if (key === 'PATH' || (process.platform === 'win32' && key.toUpperCase() === 'PATH')) delete childEnv[key];
  }
  return { ...childEnv, PATH: value };
}

export function nodeCandidates(env, platform, home, readDirectory = readdirSync) {
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  const under = (base, ...parts) => base ? path.join(base, ...parts) : '';
  const versions = (base, ...parts) => {
    if (!base || !path.isAbsolute(base)) return [];
    try {
      return readDirectory(base).filter(name => /^v?\d+\.\d+\.\d+$/.test(name))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
        .map(name => path.join(base, name, ...parts));
    } catch { return []; }
  };
  const local = env.LOCALAPPDATA;
  const share = env.XDG_DATA_HOME || under(home, '.local', 'share');
  const fnm = env.FNM_DIR || (windows ? under(env.APPDATA, 'fnm')
    : platform === 'darwin' && !env.XDG_DATA_HOME ? under(home, 'Library', 'Application Support', 'fnm') : under(share, 'fnm'));
  const volta = env.VOLTA_HOME || (windows ? under(local, 'Volta') : under(home, '.volta'));
  const defaults = windows ? [
    under(env.ProgramFiles, 'nodejs'), under(env['ProgramFiles(x86)'], 'nodejs'),
    under(local, 'Programs', 'nodejs'), under(volta, 'bin'), under(local, 'Volta', 'bin'),
    env.NVM_SYMLINK, env.FNM_MULTISHELL_PATH, under(fnm, 'aliases', 'default', 'installation'), under(fnm, 'aliases', 'default'),
    ...versions(under(fnm, 'node-versions'), 'installation'), ...versions(env.NVM_HOME || under(env.APPDATA, 'nvm')),
    ...versions(under(volta, 'tools', 'image', 'node')),
  ] : [
    '/opt/homebrew/bin', '/usr/local/bin', under(volta, 'bin'), under(env.FNM_MULTISHELL_PATH, 'bin'),
    under(fnm, 'aliases', 'default', 'bin'), under(fnm, 'aliases', 'default', 'installation', 'bin'),
    under(env.ASDF_DATA_DIR || under(home, '.asdf'), 'shims'), under(env.MISE_DATA_DIR || under(share, 'mise'), 'shims'),
    ...versions(under(env.NVM_DIR || under(home, '.nvm'), 'versions', 'node'), 'bin'),
    ...versions(under(fnm, 'node-versions'), 'installation', 'bin'),
    ...versions(under(volta, 'tools', 'image', 'node'), 'bin'),
    ...versions(under(env.ASDF_DATA_DIR || under(home, '.asdf'), 'installs', 'nodejs'), 'bin'),
    ...versions(under(env.MISE_DATA_DIR || under(share, 'mise'), 'installs', 'node'), 'bin'),
  ];
  const pathValue = env.PATH ?? (windows ? Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] : '');
  const dirs = [...pathEntries(pathValue, platform), ...defaults.filter(Boolean).flatMap(dir => pathEntries(dir, platform))];
  return [...new Set(dirs.map(dir => path.join(dir, windows ? 'node.exe' : 'node')))];
}

function probeVersion(candidate) {
  if (!existsSync(candidate)) return;
  const result = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 750, windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : 'version unavailable';
}

export function findNode({
  version = process.versions.node, execPath = process.execPath,
  candidates, probe = probeVersion,
} = {}) {
  if (Number(version.split('.')[0]) >= 22) return execPath;
  const rejected = [execPath + ' (v' + version + ')'];
  for (const candidate of candidates ?? nodeCandidates(process.env, process.platform, homedir())) {
    if (candidate === execPath) continue;
    const found = probe(candidate);
    if (!found) continue;
    if (/^v\d+\.\d+\.\d+/.test(found) && Number(found.slice(1).split('.')[0]) >= 22) return candidate;
    rejected.push(candidate + ' (' + found + ')');
  }
  throw new Error('Session Title requires Node.js 22 or newer. Detected: ' + rejected.join(', ')
    + '. Install Node.js 22+ from https://nodejs.org/ and put it on PATH.');
}

// Return true when a newer Node is taking over this launcher.
export function relaunchOnSupportedNode(entry) {
  if (Number(process.versions.node.split('.')[0]) >= 22) return false;
  try {
    const node = findNode();
    const delimiter = process.platform === 'win32' ? win32.delimiter : posix.delimiter;
    const child = spawn(node, [fileURLToPath(entry), ...process.argv.slice(2)], {
      stdio: 'inherit', windowsHide: true,
      env: withPath(process.env, [dirname(node), process.env.PATH].filter(Boolean).join(delimiter)),
    });
    child.once('error', reportLaunchError);
    child.once('exit', (code, signal) => {
      if (signal && process.platform !== 'win32') {
        for (const [name, forward] of signals) process.removeListener(name, forward);
        process.kill(process.pid, signal);
      }
      process.exitCode = code ?? 1;
    });
    // Hosts may terminate the launcher before closing its inherited stdin.
    const signals = ['SIGINT', 'SIGTERM'].map(name => [name, () => child.kill(name)]);
    for (const [name, forward] of signals) {
      process.once(name, forward);
      child.once('close', () => process.removeListener(name, forward));
    }
  } catch (error) { reportLaunchError(error); }
  return true;
}

function reportLaunchError(error) {
  console.error(error.message);
  process.exitCode = 1;
}
