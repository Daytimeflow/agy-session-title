import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './entry.mjs';
import { readStopInput } from './stop-input.mjs';

function smallJson(dir, name, cap) {
  try {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isFile() && info.size <= cap) return JSON.parse(readFileSync(path, 'utf8'));
  } catch { /* Unavailable data is handled by the worker or defaults. */ }
}

async function onStop() {
  const { AGY_SESSION_TITLE_HOOK, PLUGIN_DATA: dir, ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN } = process.env;
  if (AGY_SESSION_TITLE_HOOK === '1' || !dir) return;
  // Refresh the write bridge independently of the title generation mode.
  if (ANTIGRAVITY_LS_ADDRESS && ANTIGRAVITY_CSRF_TOKEN) {
    const { spawn } = await import('node:child_process');
    const bridge = spawn(process.execPath, [fileURLToPath(new URL('./cli.mjs', import.meta.url)), '--cache-ls'], {
      detached: true, stdio: 'ignore', env: { ...process.env, AGY_SESSION_TITLE_HOOK: '1' },
    });
    bridge.on('error', () => {});
    bridge.unref();
  }
  const settings = smallJson(dir, 'settings.json', 16 * 1024);
  if (settings?.mode !== 'background' || settings.enabled === false) return;
  if (settings.autoTitle === false && settings.dynamicRetitle === false && !settings.dynamicHistoryRetitle) return;
  const event = await readStopInput(process.stdin);
  const id = event?.conversationId ?? event?.conversation_id ?? event?.session_id;
  const path = event?.transcriptPath ?? event?.transcript_path;
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)
    || event.continuationActive || event.continuation_active
    || event.fullyIdle === false || ['ERROR', 'USER_CANCELED'].includes(String(event.terminationReason).toUpperCase())) return;
  if (typeof event.lastUserInput === 'string') {
    // Keep the command check local so the hook stays independent of the adapter bundle.
    const requests = [...event.lastUserInput.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi)];
    const text = (requests.length ? requests.map(match => match[1]).join('\n') : event.lastUserInput).trim();
    if (!text
      || /^\/(?:compact|clear|reset|new|help|status|cost|context|history|model|undo|exit|quit)(?:\s|$)/i.test(text)
      || /^\/[A-Za-z0-9_.:-]+(?:\s+\/[A-Za-z0-9_.:-]+)*$/.test(text)) return;
  }
  const records = smallJson(dir, 'state.json', 64 * 1024)?.conversations;
  const record = records && Object.hasOwn(records, id) ? records[id] : undefined;
  const allowDynamic = settings.dynamicRetitle || (Boolean(record?.historical) && settings.dynamicHistoryRetitle);
  if (!record?.pending && (record?.lockedByUser || (record?.generatedTitle && !allowDynamic)
    || (!record?.generatedTitle && settings.autoTitle === false && !settings.dynamicHistoryRetitle))) return;
  const input = { conversationId: id };
  if (typeof path === 'string' && path.length < 4096) input.transcriptPath = path;
  if (typeof event.lastUserInput === 'string') input.lastUserInput = event.lastUserInput;
  const { spawn } = await import('node:child_process');
  const worker = spawn(process.execPath, [fileURLToPath(new URL('./worker.mjs', import.meta.url))], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
    env: { ...process.env, AGY_SESSION_TITLE_HOOK: '1' },
  });
  worker.on('error', () => {});
  worker.stdin.on('error', () => {});
  worker.stdin.end(JSON.stringify(input));
  worker.unref();
}

async function onPre() {
  const { AGY_SESSION_TITLE_HOOK, PLUGIN_DATA, ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN } = process.env;
  if (AGY_SESSION_TITLE_HOOK === '1' || !PLUGIN_DATA || (ANTIGRAVITY_LS_ADDRESS && ANTIGRAVITY_CSRF_TOKEN)) return;
  if (smallJson(PLUGIN_DATA, 'settings.json', 16 * 1024)?.enabled === false) return;
  // Reuse the CLI bundle so Stop keeps its lightweight entry point.
  const { preInvocation } = await import(new URL('./cli.mjs', import.meta.url));
  return preInvocation(PLUGIN_DATA);
}

if (isMain(import.meta.url)) {
  let result;
  try {
    if (process.argv[2] === '--pre') result = await onPre();
    else await onStop();
  } catch { /* Hooks always allow the host to proceed. */ }
  process.stdout.write(JSON.stringify(result ?? {}) + '\n');
}
