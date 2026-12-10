import { relaunchOnSupportedNode } from './node-runtime.mjs';

if (!relaunchOnSupportedNode(import.meta.url)) {
  const { runServer } = await import('../dist/server.mjs');
  await runServer();
}
