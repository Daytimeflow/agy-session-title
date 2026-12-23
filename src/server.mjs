import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isMain } from './entry.mjs';
import { cacheBridgeCommand } from './bridge-command.mjs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { createAgyAdapter, isBridgeIssue, localDataRoot } from './core/agy-adapter.mjs';
import { createStore, dataDirectory, errorDetails, providerSchema, settingsPatch } from './core/store.mjs';
import { createTitleService } from './core/title-service.mjs';
import { createTelemetryService } from './core/telemetry.mjs';
import { TYPES } from './core/title-engine.mjs';
import packageInfo from '../package.json' with { type: 'json' };

export const APP_URI = 'ui://agy-session-title/app.html';
const id = z.string().max(128);
const setTitleSchema = {
  conversationId: id.optional(),
  type: z.enum(Object.keys(TYPES)),
  theme: z.string().max(4000),
  userMessage: z.string().max(16384).optional(),
  force: z.boolean().optional(),
};

function result(value, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
    ...(isError && { isError: true }),
  };
}

export function createMcpServer({ store, adapter, env = process.env, dir = dataDirectory(env), localRoot = localDataRoot(env, dir), htmlUrl = new URL('./app.html', import.meta.url) }) {
  const server = new McpServer({ name: 'agy-session-title', version: packageInfo.version });
  const service = createTitleService({ store, adapter, env });
  const telemetry = createTelemetryService({ store, adapter, env, localRoot });
  const both = ['model', 'app'];
  const appOnly = ['app'];

  const cli = fileURLToPath(new URL('../bin/agy-title-cli.mjs', import.meta.url));
  const repairCommand = cacheBridgeCommand(cli, resolve(dir));

  async function connectionStatus() {
    try {
      await adapter.listConversations(1);
      return { connected: true };
    } catch (error) {
      return { connected: false, ...errorDetails(error), ...(isBridgeIssue(error.code) && { repairCommand }) };
    }
  }

  function tool(name, title, description, inputSchema, visibility, action, metadata = {}) {
    const config = {
      title, description, inputSchema: z.object(inputSchema),
      _meta: { ui: { visibility, ...(name === 'open_session_title_panel' && { resourceUri: APP_URI }) }, ...metadata },
    };
    const handle = async args => {
      try { return result(await action(args)); } catch (error) { return result(errorDetails(error), true); }
    };
    if (name === 'open_session_title_panel') registerAppTool(server, name, config, handle);
    else server.registerTool(name, config, handle);
  }

  tool('open_session_title_panel', 'Session Title', 'Open the policies and history panel.', {}, both,
    async () => {
      let message = 'Session Title is available in Antigravity App. In a text client, use get_title_status or the plugin CLI.';
      const ls = await connectionStatus();
      if (isBridgeIssue(ls.code)) {
        message += ` ${ls.code}: if run_command is available, run ${ls.repairCommand} in the current Antigravity session. The panel rechecks automatically.`;
      }
      return { opened: true, message };
    }, {
      'com.google.antigravity/ui': { entrypoints: [
        { type: 'aux_pane', title: 'Session Title' },
        { type: 'global', title: 'Session Title' },
      ] },
    });
  tool('get_title_status', 'Title status', 'Check a conversation title, settings, lock and Antigravity connection.', { conversationId: id.optional() },
    both, service.getTitleStatus);
  tool('set_session_title', 'Set title', 'Set a structured title for a top-level conversation. Automatic requests follow zero-config policies and require a real user turn. Use force only for explicit manual requests. A locked title stays protected.',
    setTitleSchema, both, service.setSessionTitle);
  tool('app_get_dashboard', 'Session dashboard', 'Read policies, recent conversations and the last batch.', {}, appOnly, async args => {
    const dashboard = await service.dashboard(args);
    if (isBridgeIssue(dashboard.ls.code)) dashboard.ls.repairCommand = repairCommand;
    return dashboard;
  });
  tool('app_get_connection_status', 'Check write connection', 'Check the Antigravity write connection without reading history.', {}, appOnly, connectionStatus);
  tool('app_refresh_models', 'Refresh local models', 'Probe the local Antigravity CLI model list.', {}, appOnly, service.refreshModels);
  tool('app_update_settings', 'Save settings', 'Update title policies and background model configuration.',
    { settings: settingsPatch, apiKey: z.string().max(16384).optional() }, appOnly, ({ settings, apiKey }) => store.updateSettings(settings, apiKey));
  tool('app_test_provider', 'Test model', 'Test an unsaved model configuration without changing settings or conversation state.',
    { provider: providerSchema, apiKey: z.string().max(16384).optional(), sampleMessage: z.string().trim().min(1).max(16384).optional() }, appOnly, service.testProvider);
  tool('app_fetch_provider_models', 'List API models', 'Fetch models from an API endpoint without saving the configuration.',
    { provider: providerSchema, apiKey: z.string().max(16384).optional() }, appOnly, service.fetchApiModels);
  tool('app_toggle_lock', 'Change title lock', 'Lock or unlock a conversation title.',
    { conversationId: id, locked: z.boolean() }, appOnly, service.toggleLock);
  tool('app_restore_previous_title', 'Restore previous title', 'Restore the last title for an unlocked conversation.',
    { conversationId: id, expectedTitle: z.string().optional() }, appOnly, service.restorePreviousTitle);
  tool('app_preview_history', 'Preview history', 'Generate suggestions for recent conversations without updating any titles.',
    { filter: z.enum(['unformatted', 'all']).optional(), useModel: z.boolean().optional(),
      offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(50).optional(),
      conversationIds: z.array(id).max(50).optional() }, appOnly, service.previewHistory);
  tool('app_apply_retitles', 'Apply edited titles', 'Apply selected titles from a preview and save a rollback snapshot.',
    { items: z.array(z.object({ conversationId: id, title: z.string().max(4000), expectedTitle: z.string().max(4000).optional() })).min(1).max(50) },
    appOnly, service.applyRetitles);
  tool('app_rollback_batch', 'Undo last batch', 'Restore titles from the latest batch while protecting later user edits.', {},
    appOnly, service.rollbackBatch);
  tool('app_get_telemetry', 'Context & usage telemetry', 'Read local account quota rings, active session context health, cache hit rate, model share, and activity telemetry.',
    { window: z.enum(['24h', '7d', '30d']).optional(), conversationId: id.optional(), refreshQuota: z.boolean().optional() },
    appOnly, telemetry.getTelemetry);

  registerAppResource(server, 'Session Title', APP_URI, { mimeType: RESOURCE_MIME_TYPE, _meta: { ui: { csp: {} } } },
    async () => ({ contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlUrl, 'utf8') }] }));
  return server;
}

export async function runServer() {
  const { values } = parseArgs({ options: { 'data-dir': { type: 'string' } } });
  const dir = values['data-dir'] ?? dataDirectory();
  const store = createStore(dir);
  const adapter = createAgyAdapter({ store, localRoot: localDataRoot(process.env, dir) });
  await createMcpServer({ store, adapter, dir }).connect(new StdioServerTransport());
}

if (isMain(import.meta.url)) await runServer();
