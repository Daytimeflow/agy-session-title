import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheBridgeCommand } from './bridge-command.mjs';
import { createAgyAdapter, isBridgeIssue } from './core/agy-adapter.mjs';
import { assertConversationId } from './core/store.mjs';
import { isChildConversation } from './core/conversation-input.mjs';

export const PRE_INVOCATION_LOCK_TIMEOUT_MS = 100;

export async function preInvocation(dir, store, getEvent) {
  let reason;
  try {
    await createAgyAdapter({ store, bridgeLockTimeoutMs: PRE_INVOCATION_LOCK_TIMEOUT_MS }).probeBridge();
    return { ready: true };
  } catch (error) {
    // Skip prompting while a cached bridge still exists. This also avoids waiting
    // for the same lock twice if cleanup could not acquire it.
    if (!isBridgeIssue(error.code) || store.readBridge()) return;
    reason = error.code;
  }
  const event = await getEvent();
  if (!event || isChildConversation(event)) return;
  const conversationId = assertConversationId(event.conversationId ?? event.conversation_id ?? event.session_id);
  if (!await store.claimBridgeHint(conversationId, { lockTimeoutMs: PRE_INVOCATION_LOCK_TIMEOUT_MS })) return;

  const root = process.env.PLUGIN_ROOT || fileURLToPath(new URL('..', import.meta.url));
  const command = cacheBridgeCommand(resolve(root, 'bin/agy-title-cli.mjs'), resolve(dir));
  return {
    response: {
      injectSteps: [{ systemMessage: { systemMessage:
        `[agy-session-title auto-bridge] Title writes are unavailable (${reason}). `
        + `To refresh the bridge for this session, run once if run_command is available:\n${command}\n`
        + 'Continue the user’s task. If title writing remains unavailable and is needed, report the connection error.',
      } }],
      terminationBehavior: '',
    },
  };
}
