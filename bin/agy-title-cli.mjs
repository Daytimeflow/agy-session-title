#!/usr/bin/env node
import { relaunchOnSupportedNode } from './node-runtime.mjs';

if (!relaunchOnSupportedNode(import.meta.url)) {
  const { runCli } = await import('../dist/cli.mjs');
  await runCli();
}
