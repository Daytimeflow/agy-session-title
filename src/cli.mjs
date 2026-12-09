import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createAgyAdapter, localDataRoot } from './core/agy-adapter.mjs';
import { createStore, dataDirectory, errorDetails, PluginError } from './core/store.mjs';
import { createTitleService } from './core/title-service.mjs';
import { isMain } from './entry.mjs';

export { preInvocation } from './pre-invocation.mjs';

const boolean = { type: 'boolean' };
const string = { type: 'string' };
const commands = ['status', 'set', 'preview-history', 'apply-history', 'rollback', 'get-settings', 'set-settings', 'cache-ls'];
const usage = `agy-title-cli.mjs [--data-dir DIR | --surface app|cli] COMMAND

  --status [--conversation-id ID]
  --set --type TYPE --theme THEME [--conversation-id ID] [--user-message TEXT] [--force]
  --preview-history [--filter unformatted|all] [--llm]
  --apply-history path/to/items.json
  --rollback
  --get-settings
  --set-settings '{"dynamicHistoryRetitle":true}' [--api-key-stdin]
  --cache-ls
`;

async function main() {
  let args;
  try {
    args = parseArgs({ allowPositionals: false, options: {
      status: boolean, set: boolean, 'preview-history': boolean, 'apply-history': string, rollback: boolean,
      'get-settings': boolean, 'set-settings': string, 'cache-ls': boolean, 'data-dir': string, surface: string,
      'conversation-id': string, type: string, theme: string, 'user-message': string, force: boolean,
      filter: string, llm: boolean, 'api-key-stdin': boolean, help: boolean,
    } }).values;
  } catch (error) {
    throw new PluginError('INVALID_ARGUMENTS', error.message);
  }
  if (args.help) {
    process.stdout.write(usage);
    return;
  }
  const actions = commands.filter(command => args[command] !== undefined);
  if (actions.length !== 1 || (args.surface && !['app', 'cli'].includes(args.surface))) {
    throw new PluginError('INVALID_ARGUMENTS', 'Choose one command and a supported surface. See --help.');
  }
  const command = actions[0];
  const dir = args['data-dir'] ?? dataDirectory(process.env, args.surface === 'cli');
  const store = createStore(dir);
  const adapter = createAgyAdapter({
    store, localRoot: process.env.AGY_SESSION_TITLE_LOCAL_ROOT
      ?? (args.surface === 'cli' ? join(homedir(), '.gemini', 'antigravity-cli') : localDataRoot(process.env, dir)),
  });
  const service = createTitleService({ store, adapter });
  const conversationId = args['conversation-id'];
  let output;
  switch (command) {
    case 'cache-ls':
      output = await adapter.cacheBridge();
      break;
    case 'status':
      output = await service.getTitleStatus({ conversationId });
      if (!output.ls.connected) process.exitCode = 1;
      break;
    case 'set':
      if (!args.type || !args.theme) throw new PluginError('INVALID_ARGUMENTS', 'Provide --type and --theme.');
      output = await service.setSessionTitle({ conversationId, type: args.type, theme: args.theme,
        userMessage: args['user-message'], force: args.force });
      break;
    case 'preview-history':
      if (args.filter && !['all', 'unformatted'].includes(args.filter)) throw new PluginError('INVALID_ARGUMENTS', 'Use --filter all or unformatted.');
      output = await service.previewHistory({ filter: args.filter, useModel: args.llm });
      break;
    case 'apply-history': {
      const input = parseJson(await readFile(args[command], 'utf8'));
      const items = z.array(z.strictObject({
        conversationId: z.string().max(128), title: z.string().max(4000), expectedTitle: z.string().max(4000).optional(),
      })).min(1).max(50).safeParse(Array.isArray(input) ? input : input?.items);
      if (!items.success) throw new PluginError('INVALID_ITEMS', 'Provide 1–50 {conversationId,title,expectedTitle?} objects.');
      output = await service.applyRetitles({ items: items.data });
      break;
    }
    case 'rollback':
      output = await service.rollbackBatch();
      break;
    case 'get-settings':
      output = store.settingsView();
      break;
    case 'set-settings': {
      const patch = parseJson(args[command]);
      if (args['api-key-stdin'] && process.stdin.isTTY) throw new PluginError('INVALID_ARGUMENTS', 'Pipe a key to stdin or omit --api-key-stdin.');
      let key;
      if (args['api-key-stdin']) {
        key = '';
        for await (const chunk of process.stdin.setEncoding('utf8')) {
          key += chunk;
          if (key.length > 16386) throw new PluginError('INVALID_API_KEY', 'The API key exceeds the supported length.');
        }
        key = key.replace(/\r?\n$/, '');
      }
      output = await store.updateSettings(patch, key);
      break;
    }
  }
  if (output.results?.some(row => row.code)) process.exitCode = 1;
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { throw new PluginError('INVALID_JSON', 'Provide valid JSON for this command.'); }
}

export async function runCli() {
  try { await main(); } catch (error) {
    process.stdout.write(JSON.stringify(errorDetails(error)) + '\n');
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url)) await runCli();
