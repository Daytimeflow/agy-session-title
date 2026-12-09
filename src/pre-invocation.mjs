import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheBridgeCommand } from './bridge-command.mjs';
import { createAgyAdapter, isBridgeIssue } from './core/agy-adapter.mjs';
import { assertConversationId, createStore } from './core/store.mjs';
import { readStopInput } from './stop-input.mjs';

export async function preInvocation(dir) {
  const store = createStore(dir);
  // Check the parsed settings before making a request or writing a hint.
  if (!store.getSettings().enabled) return;
  let reason;
  try {
    await createAgyAdapter({ store }).probeBridge();
    return;
  } catch (error) {
    if (!isBridgeIssue(error.code)) return;
    reason = error.code;
  }
  const event = await readStopInput(process.stdin);
  if (!event) return;
  const conversationId = assertConversationId(event.conversationId);
  if (!await store.claimBridgeHint(conversationId)) return;

  const root = process.env.PLUGIN_ROOT || fileURLToPath(new URL('..', import.meta.url));
  const command = cacheBridgeCommand(resolve(root, 'bin/agy-title-cli.mjs'), resolve(dir));
  return {
    injectSteps: [{ systemMessage: { systemMessage:
      `[agy-session-title auto-bridge] Title writes are unavailable (${reason}). `
      + `To refresh the bridge for this session, run once if run_command is available:\n${command}\n`
      + 'Continue the user’s task. If title writing remains unavailable and is needed, report the connection error.',
    } }],
    terminationBehavior: '',
  };
}
