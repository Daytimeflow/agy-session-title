import { createAgyAdapter, localDataRoot } from './core/agy-adapter.mjs';
import { assertConversationId, createStore, dataDirectory, errorDetails, PluginError } from './core/store.mjs';
import { createTitleService } from './core/title-service.mjs';
import { isMain } from './entry.mjs';
import { readStopInput } from './stop-input.mjs';

const silentSkips = new Set([
  'CHILD_CONVERSATION', 'TRANSCRIPT_UNAVAILABLE', 'CONTROL_COMMAND', 'ABORTED_STOP',
  'FIRST_TITLE_ONLY', 'ALREADY_EVALUATED', 'WORK_IN_PROGRESS',
]);

async function main() {
  const dir = dataDirectory();
  const store = createStore(dir);
  const adapter = createAgyAdapter({ store, localRoot: localDataRoot(process.env, dir) });
  const service = createTitleService({ store, adapter });
  let conversationId = null;
  let outcome;
  try {
    const [arg, value] = process.argv.slice(2);
    const input = arg === undefined ? await readStopInput(process.stdin)
      : JSON.parse(arg === '--input' ? value : arg.startsWith('--input=') ? arg.slice(8) : arg);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new PluginError('INVALID_WORKER_INPUT', 'Pass a JSON object with the title hook event details.');
    }
    try { conversationId = assertConversationId(input.conversationId ?? input.conversation_id ?? input.session_id); }
    catch { /* The service handles missing or invalid IDs. */ }
    const result = await service.runBackground(input);
    if (silentSkips.has(result.reason)) return;
    outcome = { updated: result.updated, code: result.providerError ?? result.reason ?? 'UPDATED', source: result.source, conversationId };
  } catch (error) {
    outcome = { updated: false, ...errorDetails(error), conversationId };
    process.exitCode = 1;
  }
  try {
    await store.saveWorkerStatus({ ...outcome, updatedAt: new Date().toISOString() });
  } catch (error) {
    process.stderr.write(JSON.stringify(errorDetails(error)) + '\n');
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url)) await main();
