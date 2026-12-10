import { execFile, spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';

export const windows = process.platform === 'win32';
export const nodePath = [dirname(process.execPath), ...(windows ? [] : ['/usr/bin', '/bin'])].join(delimiter);
export const minimalEnv = windows
  ? { PATH: nodePath, SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE }
  : { PATH: nodePath };

export function hostShell(command) {
  return windows
    ? [join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/s', '/c', '"' + command + '"'], { windowsVerbatimArguments: true }]
    : ['/bin/sh', ['-c', command]];
}

const execute = promisify(execFile);
export function execHost(command, options) {
  const [file, args, shellOptions] = hostShell(command);
  return execute(file, args, { ...shellOptions, ...options, windowsHide: true });
}
export function spawnHost(command, options) {
  const [file, args, shellOptions] = hostShell(command);
  return spawn(file, args, { ...shellOptions, ...options, windowsHide: true });
}

export async function mockCli(dir, name, code) {
  const imports = "const { appendFileSync, copyFileSync, readFileSync, writeFileSync } = require('node:fs');\n";
  if (windows) {
    await writeFile(join(dir, name + '.cjs'), imports + code);
    await writeFile(join(dir, name + '.cmd'),
      '@echo off\r\nset "dp0=%~dp0"\r\nset "_prog=node"\r\n"%_prog%" "%dp0%\\' + name + '.cjs" %*\r\n');
  } else {
    await writeFile(join(dir, name), '#!/usr/bin/env node\n' + imports + code, { mode: 0o755 });
  }
}
