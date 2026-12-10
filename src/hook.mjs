import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './entry.mjs';
import { isAbortedStop, isBusyStop, isChildConversation, isControlOnlyMessage } from './core/conversation-input.mjs';
import { assertConversationId, createStore, recordFor } from './core/store.mjs';
import { PRE_INVOCATION_LOCK_TIMEOUT_MS, preInvocation } from './pre-invocation.mjs';
import { readStopInput } from './stop-input.mjs';

function launch(entry, args = [], input) {
  const child = spawn(process.execPath, [fileURLToPath(new URL(entry, import.meta.url)), ...args], {
    detached: true,
    windowsHide: true,
    stdio: [input ? 'pipe' : 'ignore', 'ignore', 'ignore'],
    env: { ...process.env, AGY_SESSION_TITLE_HOOK: '1' },
  });
  child.on('error', () => {});
  if (input) {
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  }
  child.unref();
}

function workerInput(event) {
  if (!event || isChildConversation(event)) return;
  const lastUserInput = event.lastUserInput ?? event.last_user_input;
  if (typeof lastUserInput === 'string' && isControlOnlyMessage(lastUserInput)) return;
  const path = event.transcriptPath ?? event.transcript_path;
  return {
    conversationId: assertConversationId(event.conversationId ?? event.conversation_id ?? event.session_id),
    ...(typeof path === 'string' && path.length < 4096 && { transcriptPath: path }),
    ...(typeof lastUserInput === 'string' && { lastUserInput }),
  };
}

async function onStop(store, hasHostBridge) {
  // Keep bridge refresh independent of naming settings and skip nested events.
  let settings;
  try { settings = store.getSettings(); } catch { /* A valid host bridge can still be refreshed. */ }
  const background = settings?.enabled && settings.mode === 'background'
    && (settings.autoTitle || settings.dynamicRetitle || settings.dynamicHistoryRetitle);
  if (!background && !hasHostBridge) return;
  const event = await readStopInput(process.stdin);
  if (isChildConversation(event)) return;
  if (hasHostBridge) launch('./cli.mjs', ['--cache-ls']);
  if (!background || !event || isAbortedStop(event)) return;
  const input = workerInput(event);
  if (!input) return;
  const record = recordFor(store.getState(), input.conversationId);
  if (record?.lockedByUser) return;
  const busy = isBusyStop(event);
  if (record?.generatedTitle || record?.source === 'restore') {
    const dynamic = settings.dynamicRetitle || ((record.historical || record.source === 'restore') && settings.dynamicHistoryRetitle);
    if (busy || (!dynamic && !record.pending)) return;
  } else if (!record?.pending && !settings.autoTitle && !settings.dynamicHistoryRetitle && (busy || !settings.dynamicRetitle)) return;
  // The worker also checks the live title. Local state may predate a host write or another hook.
  launch('./worker.mjs', [], busy ? { ...input, fullyIdle: false } : input);
}

async function onPre(store, dir, hasHostBridge) {
  const settings = store.getSettings();
  if (!settings.enabled) return;
  let input;
  const getEvent = () => input ??= readStopInput(process.stdin);
  const bridge = hasHostBridge ? { ready: true } : await preInvocation(dir, store, getEvent);
  if (bridge?.ready && settings.mode === 'background' && settings.autoTitle) {
    const event = await getEvent();
    const details = workerInput(event);
    if (!details) return;
    const record = recordFor(store.getState(), details.conversationId);
    if (!record?.lockedByUser && !record?.generatedTitle && record?.source !== 'restore'
      && !record?.historical && await store.claimFirstTitleAttempt(details.conversationId,
        { lockTimeoutMs: PRE_INVOCATION_LOCK_TIMEOUT_MS })) {
      launch('./worker.mjs', [], { ...details, firstOnly: true });
    }
  }
  return bridge?.response;
}

export async function runHook(pre = process.argv[2] === '--pre') {
  let result;
  try {
    const { AGY_SESSION_TITLE_HOOK, PLUGIN_DATA: dir, ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN } = process.env;
    if (AGY_SESSION_TITLE_HOOK !== '1' && dir) {
      const store = createStore(dir);
      const hasHostBridge = Boolean(ANTIGRAVITY_LS_ADDRESS && ANTIGRAVITY_CSRF_TOKEN);
      if (pre) result = await onPre(store, dir, hasHostBridge);
      else await onStop(store, hasHostBridge);
    }
  } catch { /* Hooks always allow the host to proceed. */ }
  return result;
}

if (isMain(import.meta.url)) process.stdout.write(JSON.stringify(await runHook() ?? {}) + '\n');
