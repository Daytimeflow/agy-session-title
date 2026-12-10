import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { relaunchOnSupportedNode } from './node-runtime.mjs';

function settingsAt(dir) {
  const filename = join(dir, 'settings.json');
  let fd;
  try {
    if (!statSync(filename).isFile()) return;
    fd = openSync(filename, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 16 * 1024) return;
    const buffer = Buffer.alloc(info.size);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    return JSON.parse(buffer.toString('utf8', 0, size));
  } catch { /* A host bridge can still be refreshed without settings. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

function dispatchStop() {
  // Inherit the host input without reading it in the foreground process.
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/hook.mjs', import.meta.url))], {
    detached: true, windowsHide: true, stdio: ['inherit', 'ignore', 'ignore'],
  });
  child.once('error', () => {});
  child.unref();
}

if (!relaunchOnSupportedNode(import.meta.url)) {
  const { AGY_SESSION_TITLE_HOOK, PLUGIN_DATA, ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN } = process.env;
  const active = AGY_SESSION_TITLE_HOOK !== '1' && Boolean(PLUGIN_DATA);
  if (process.argv[2] === '--pre') {
    let result;
    if (active && settingsAt(PLUGIN_DATA)?.enabled !== false) {
      try {
        const { runHook } = await import('../dist/hook.mjs');
        result = await runHook(true);
      } catch { /* Preserve the hook response even when the bundle is unavailable. */ }
    }
    process.stdout.write(JSON.stringify(result ?? {}) + '\n');
  } else {
    process.stdout.write('{}\n');
    if (active && ((ANTIGRAVITY_LS_ADDRESS && ANTIGRAVITY_CSRF_TOKEN)
      || settingsAt(PLUGIN_DATA)?.mode === 'background')) dispatchStop();
  }
}
