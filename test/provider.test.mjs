import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { mockCli, nodePath, windows } from './platform-fixtures.mjs';
import { discoverProviderCatalog, fetchProviderModels, PROVIDER_PRESETS, readDshCatalog, resolveAgyCliModel, testProvider } from '../src/core/provider.mjs';
import { API_PROVIDER_KINDS, createStore, DEFAULT_SETTINGS } from '../src/core/store.mjs';

async function dirFor(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agy-provider-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function setEnv(t, changes) {
  const old = Object.fromEntries(Object.keys(changes).map(key => [key, process.env[key]]));
  Object.assign(process.env, changes);
  t.after(() => { for (const [key, value] of Object.entries(old)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
}
async function runTest(dir, provider) {
  return testProvider({ store: createStore(join(dir, 'store')), settings: DEFAULT_SETTINGS, provider });
}

test('catalog merges presets and opt-in discovery and reads DSH identifiers safely', async t => {
  const dir = await dirFor(t);
  await mkdir(join(dir, '.dsh/profiles/headless'), { recursive: true });
  const catalogFixture = ['secret', 'never', 'exposed'].join('-');
  await writeFile(join(dir, '.dsh/profiles/headless/cordis.patch.yml'), `- id: provider-plugin\n  config:\n    providers:\n      local-provider:\n        apiKey: ${catalogFixture}\n        models:\n          alpha-model:\n            name: Alpha\n            limits:\n              nested-secret-field: ignored\n          beta-model:\n            name: Beta\n      sequence-provider:\n        models:\n        - id: org/sequence-model\n          name: Example\n- id: agent-default-model\n  config:\n    provider: local-provider\n    model: alpha-model\n    other: !!js/function 'throw new Error()'\n`);
  await writeFile(join(dir, '.dsh/cordis.patch.yml'), '- id: agent-default-model\n  config:\n    provider: other\n    model: old\n');
  await mockCli(dir, 'agy', String.raw`appendFileSync(process.env.PROBE_LOG, 'probe\n');
    console.log('custom-model\tFriendly Model\ncustom-model\tDuplicate\ninvalid row');`);
  const env = { PATH: [dir, nodePath].join(delimiter), HOME: dir, PROBE_LOG: join(dir, 'probe.log') };
  const fallback = await discoverProviderCatalog({ env });
  assert.deepEqual(fallback.providers['agy-cli'].models, PROVIDER_PRESETS.agyModels);
  assert.deepEqual(fallback.providers['agy-cli'].models.map(item => item.id), ['', 'flash_lite', 'flash', 'pro']);
  assert.deepEqual(fallback.providers['codex-cli'].models.map(item => item.id), ['', 'gpt-5.4-mini', 'gpt-5.4', 'o4-mini']);
  await assert.rejects(readFile(env.PROBE_LOG), { code: 'ENOENT' });
  const catalog = await discoverProviderCatalog({ env, probeAgyModels: true });
  assert.equal(catalog.providers['agy-cli'].installed, true);
  assert.deepEqual(catalog.providers['agy-cli'].models.map(item => item.id), [...PROVIDER_PRESETS.agyModels.map(item => item.id), 'custom-model']);
  assert.deepEqual(readDshCatalog(env).models.map(item => item.id), ['local-provider/alpha-model', 'local-provider/beta-model', 'sequence-provider/org/sequence-model']);
  assert.equal(catalog.providers['dsh-cli'].supportsModel, true);
  assert.deepEqual(catalog.providers['dsh-cli'].models.map(item => item.id), [
    '', 'local-provider/alpha-model', 'local-provider/beta-model', 'sequence-provider/org/sequence-model', 'deepseek-chat', 'deepseek-reasoner',
  ]);
  assert.equal(catalog.vendors.find(vendor => vendor.id === 'gemini').baseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(catalog.vendors.find(vendor => vendor.id === 'lm-studio').baseUrl, 'http://127.0.0.1:1234/v1');
  assert.equal(catalog.providers['openai-compatible'].efforts[0].id, '');
  for (const p of Object.values(catalog.providers)) { assert.equal(p.supportsModel, true); assert.ok(Array.isArray(p.models)); assert.ok(Array.isArray(p.efforts)); }
  assert.doesNotMatch(JSON.stringify(catalog), /secret-never-exposed/);
  await discoverProviderCatalog({ env, probeAgyModels: true });
  assert.equal(await readFile(env.PROBE_LOG, 'utf8'), 'probe\nprobe\n');
});

test('Codex catalogs expose only a safe configured root model without writing the config', async t => {
  const dir = await dirFor(t);
  await mkdir(join(dir, '.codex'));
  const config = join(dir, '.codex/config.toml');
  const catalog = async () => (await discoverProviderCatalog({ env: { HOME: dir, PATH: dir } })).providers['codex-cli'].models.map(item => item.id);
  const contents = '# local choice\nmodel = "custom/fast-model" # comment\n[model_providers.test]\napi_key = "private"\nmodel = "nested"\n';
  await writeFile(config, contents, { mode: windows ? 0o600 : 0o400 });
  assert.deepEqual(await catalog(), ['', 'custom/fast-model', 'gpt-5.4-mini', 'gpt-5.4', 'o4-mini']);
  assert.equal(await readFile(config, 'utf8'), contents);
  await rm(config);
  await writeFile(config, '[profiles.test]\nmodel = "nested"\n');
  assert.deepEqual(await catalog(), ['', 'gpt-5.4-mini', 'gpt-5.4', 'o4-mini']);
});

test('DSH patch uses defaults or selected provider and is removed on success and failure', async t => {
  const dir = await dirFor(t);
  await mkdir(join(dir, 'dsh-home/profiles/headless'), { recursive: true });
  await writeFile(join(dir, 'dsh-home/profiles/headless/cordis.patch.yml'), '- id: agent-default-model\n  config:\n    provider: configured\n    model: default-model\n');
  await mockCli(dir, 'dsh', String.raw`const args = process.argv.slice(2);
    writeFileSync(process.env.ARGS_FILE, args.join('\n') + '\n');
    if (args[2] === '--patch') copyFileSync(args[3], process.env.PATCH_COPY);
    if (process.env.FAIL_CLI === '1') process.exit(1);
    writeFileSync(process.env.PROMPT_FILE, readFileSync(0));
    console.log('fix|登录缓存超时');`);
  setEnv(t, { PATH: `${dir}${delimiter}${process.env.PATH}`, DSH_HOME: join(dir, 'dsh-home'), ARGS_FILE: join(dir, 'args'),
    PATCH_COPY: join(dir, 'patch-copy'), PROMPT_FILE: join(dir, 'prompt'), FAIL_CLI: '0' });
  for (const [provider, expected] of [
    [{ kind: 'dsh-cli', effort: 'off' }, { provider: 'configured', model: 'default-model', reasoningEffort: 'off' }],
    [{ kind: 'dsh-cli', model: 'other/model/name', effort: 'max' }, { provider: 'other', model: 'model/name', reasoningEffort: 'max' }],
    [{ kind: 'dsh-cli', model: 'custom' }, { provider: 'configured', model: 'custom' }],
  ]) {
    assert.equal((await runTest(dir, provider)).ok, true);
    const args = (await readFile(process.env.ARGS_FILE, 'utf8')).trim().split('\n');
    assert.deepEqual(args.slice(0, 3), ['--profile', 'headless', '--patch']);
    assert.deepEqual(args.slice(4), ['--permission-mode', 'read-only', '-']);
    assert.match(await readFile(process.env.PROMPT_FILE, 'utf8'), /User input:[\s\S]*登录缓存超时/);
    assert.deepEqual(JSON.parse(await readFile(process.env.PATCH_COPY, 'utf8')), [{ id: 'agent-default-model', config: expected }]);
    await assert.rejects(readFile(args[3]), { code: 'ENOENT' });
  }
  process.env.FAIL_CLI = '1';
  assert.equal((await runTest(dir, { kind: 'dsh-cli', model: 'custom' })).ok, false);
  const args = (await readFile(process.env.ARGS_FILE, 'utf8')).trim().split('\n');
  await assert.rejects(readFile(args[3]), { code: 'ENOENT' });
  process.env.FAIL_CLI = '0';
  assert.equal((await runTest(dir, { kind: 'dsh-cli' })).ok, true);
  assert.deepEqual((await readFile(process.env.ARGS_FILE, 'utf8')).trim().split('\n'), ['--profile', 'headless', '--permission-mode', 'read-only', '-']);
  await writeFile(join(dir, 'dsh-home/profiles/headless/cordis.patch.yml'), '- id: agent-default-model\n  config:\n    provider: configured\n    model: org/default-model\n');
  assert.equal((await runTest(dir, { kind: 'dsh-cli', effort: 'low' })).ok, true);
  assert.deepEqual(JSON.parse(await readFile(process.env.PATCH_COPY, 'utf8'))[0].config, { provider: 'configured', model: 'org/default-model', reasoningEffort: 'low' });
  process.env.DSH_HOME = join(dir, 'missing');
  assert.equal((await runTest(dir, { kind: 'dsh-cli', effort: 'off' })).code, 'PROVIDER_UNCONFIGURED');
  assert.equal((await runTest(dir, { kind: 'dsh-cli', model: 'custom' })).ok, true);
  assert.equal(JSON.parse(await readFile(process.env.PATCH_COPY, 'utf8'))[0].config.provider, 'deepseek-official');
});

test('AGY families resolve effort with family ceilings and preserve custom and old IDs', async t => {
  for (const [value, effort, expected] of [
    ['', 'low', ''], ['gemini-4-neon', 'xhigh', 'gemini-4-neon-xhigh'],
    ['gemini-4-carbon', 'xhigh', 'gemini-4-carbon-high'], ['claude-sonnet-5-5-low', 'xhigh', 'claude-sonnet-5-5-high'],
    ['claude-opus-5-5', 'high', 'claude-opus-5-5-high'], ['gemini-4-hydrogen-high', '', 'gemini-4-hydrogen-high'],
    ['flash_lite', 'high', 'flash_lite'], ['', '', ''],
  ]) assert.equal(resolveAgyCliModel(value, effort), expected);
  const dir = await dirFor(t);
  await mockCli(dir, 'agy', String.raw`writeFileSync(process.env.ARGS_FILE, process.argv.slice(2).join('\n') + '\n');
    console.log('fix|登录缓存超时');`);
  setEnv(t, { PATH: `${dir}${delimiter}${process.env.PATH}`, ARGS_FILE: join(dir, 'args') });
  assert.equal((await runTest(dir, { kind: 'agy-cli', model: 'gemini-4-carbon', effort: 'xhigh' })).ok, true);
  const args = (await readFile(process.env.ARGS_FILE, 'utf8')).trim().split('\n');
  assert.deepEqual(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2), ['--model', 'gemini-4-carbon-high']);
});

test('Codex passes model and effort as arguments and the prompt only on stdin', async t => {
  const dir = await dirFor(t);
  await mockCli(dir, 'codex', String.raw`writeFileSync(process.env.ARGS_FILE, process.argv.slice(2).join('\n') + '\n');
    writeFileSync(process.env.PROMPT_FILE, readFileSync(0));
    console.log('fix|登录缓存超时');`);
  setEnv(t, { PATH: `${dir}${delimiter}${process.env.PATH}`, ARGS_FILE: join(dir, 'args'), PROMPT_FILE: join(dir, 'prompt') });
  assert.equal((await runTest(dir, { kind: 'codex-cli', model: 'gpt-6-luna', effort: 'high' })).ok, true);
  const args = (await readFile(process.env.ARGS_FILE, 'utf8')).trim().split('\n');
  assert.deepEqual(args.slice(args.indexOf('-m'), args.indexOf('-m') + 4), ['-m', 'gpt-6-luna', '-c', 'model_reasoning_effort="high"']);
  assert.equal(args.at(-1), '-');
  assert.doesNotMatch(args.join('\n'), /System instructions|登录缓存超时/);
  assert.match(await readFile(process.env.PROMPT_FILE, 'utf8'), /System instructions:[\s\S]*User input:[\s\S]*登录缓存超时/);
  assert.equal((await runTest(dir, { kind: 'codex-cli', model: '', effort: '' })).ok, true);
  const defaults = (await readFile(process.env.ARGS_FILE, 'utf8')).trim().split('\n');
  assert.equal(defaults.includes('-m'), false); assert.equal(defaults.includes('-c'), false);
});

function mockApi(t, response) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, ...options, body: options.body && JSON.parse(options.body) });
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    return response instanceof Error ? Promise.reject(response) : Response.json(response.body, { status: response.status ?? 200 });
  });
  return requests;
}

test('Anthropic Messages supports prefixed and versioned endpoints, auth, and thinking', async t => {
  const anthropicFixture = ['anthropic', 'test', 'key'].join('-');
  const requests = mockApi(t, { body: { content: [
    { type: 'thinking', thinking: 'ignored' }, { type: 'text', text: 'fix|' }, { type: 'text', text: '登录缓存超时' },
  ] } });
  const store = createStore(await dirFor(t), { ANTHROPIC_API_KEY: anthropicFixture });
  for (const [baseUrl, effort, maxTokens, thinking, path] of [
    ['https://example.com/anthropic', '', 512, undefined, '/anthropic/v1/messages'],
    ['https://example.com/v2/messages/', 'off', 512, { type: 'disabled' }, '/v2/messages'],
    ['https://example.com/anthropic', 'low', 3072, { type: 'enabled', budget_tokens: 2048 }, '/anthropic/v1/messages'],
    ['https://example.com', 'medium', 9216, { type: 'enabled', budget_tokens: 8192 }, '/v1/messages'],
    ['https://example.com', 'high', 17408, { type: 'enabled', budget_tokens: 16384 }, '/v1/messages'],
  ]) {
    const response = await testProvider({ store, settings: DEFAULT_SETTINGS, provider: {
      kind: 'anthropic-messages', baseUrl, model: 'claude-haiku-4-5', effort, apiKeyEnv: 'ANTHROPIC_API_KEY',
    } });
    assert.equal(response.ok, true);
    assert.match(response.title, /登录缓存超时/);
    const req = requests.at(-1);
    assert.equal(new URL(req.url).pathname, path);
    assert.equal(req.method, 'POST');
    assert.equal(req.headers['anthropic-version'], '2023-06-01');
    assert.equal(req.headers['x-api-key'], 'anthropic-test-key');
    assert.equal(req.headers.Authorization, undefined);
    assert.equal(req.body.max_tokens, maxTokens);
    assert.deepEqual(req.body.thinking, thinking);
    assert.ok(req.body.system);
    assert.equal(req.body.messages[0].role, 'user');
  }
});

test('Gemini generates through AI Studio and Vertex Express and ignores thought parts', async t => {
  const geminiFixture = ['gemini', 'test', 'key'].join('-');
  const requests = mockApi(t, { body: { candidates: [{ content: { parts: [
    { text: 'ignored', thought: true }, { text: 'fix|' }, { text: '登录缓存超时' },
  ] } }] } });
  const store = createStore(await dirFor(t), {});
  for (const [baseUrl, id, effort, config, url] of [
    ['https://generativelanguage.googleapis.com/v1beta', 'gemini-2.5-flash', 'high', { thinkingBudget: 24576 },
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'],
    ['https://aiplatform.googleapis.com', 'gemini-3.1-pro/preview', 'off', { thinkingLevel: 'LOW' },
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-pro%2Fpreview:generateContent'],
    ['https://aiplatform.googleapis.com/v1', 'gemini-4-flash', 'medium', { thinkingLevel: 'MEDIUM' },
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-4-flash:generateContent'],
    ['https://generativelanguage.googleapis.com/v1beta', 'gemini-2.5-flash', '', undefined,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'],
  ]) {
    const response = await testProvider({ store, settings: DEFAULT_SETTINGS, apiKey: geminiFixture,
      provider: { kind: 'google-gemini', baseUrl, model: id, effort } });
    assert.equal(response.ok, true);
    assert.match(response.title, /登录缓存超时/);
    const req = requests.at(-1);
    assert.equal(req.url, url);
    assert.equal(req.headers['x-goog-api-key'], 'gemini-test-key');
    assert.deepEqual(req.body.generationConfig?.thinkingConfig, config);
    assert.ok(req.body.systemInstruction.parts[0].text);
    assert.equal(req.body.contents[0].role, 'user');
  }
});

test('OpenAI block output and DeepSeek thinking off preserve compatibility', async t => {
  const openaiFixture = ['openai', 'test', 'key'].join('-');
  const requests = mockApi(t, { body: { choices: [{ message: { content: [
    { type: 'text', text: 'fix|' }, { text: '登录缓存超时' }, { type: 'refusal', text: 'ignored' },
  ] } }] } });
  const store = createStore(await dirFor(t), {});
  for (const [host, effort, expected] of [
    ['api.deepseek.com', 'off', { thinking: { type: 'disabled' } }],
    ['api.deepseek.com', 'low', { reasoning_effort: 'low' }],
    ['api.deepseek.com.example.com', 'off', {}],
    ['api.openai.com', 'off', {}],
    ['api.openai.com', 'high', { reasoning_effort: 'high' }],
    ['api.openai.com', '', {}],
  ]) {
    const response = await testProvider({ store, settings: DEFAULT_SETTINGS, apiKey: openaiFixture,
      provider: { kind: 'openai-compatible', baseUrl: 'https://' + host + '/v1/responses/', model: 'mock', effort } });
    assert.equal(response.ok, true);
    const req = requests.at(-1);
    assert.equal(new URL(req.url).pathname, '/v1/chat/completions');
    assert.equal(req.headers.Authorization, 'Bearer openai-test-key');
    const { thinking, reasoning_effort: reasoningEffort } = req.body;
    assert.equal(reasoningEffort, expected.reasoning_effort);
    assert.deepEqual(thinking, expected.thinking);
  }
});

test('model listing handles OpenAI, Ollama, Anthropic, Gemini and echoed keys', async t => {
  const listingFixture = ['list', 'secret'].join('-');
  const store = createStore(await dirFor(t), {});
  const cases = [
    ['openai-compatible', 'https://example.com/v1/chat/completions', 'list-secret', '/v1/models',
      { data: [{ id: 'one' }, { id: 'one' }, { id: 'list-secret' }] }, [{ id: 'one', label: 'one' }], { Authorization: 'Bearer list-secret' }],
    ['openai-compatible', 'http://[::1]:11434/v1', undefined, '/v1/models',
      { models: [{ name: 'qwen2.5:7b' }] }, [{ id: 'qwen2.5:7b', label: 'qwen2.5:7b' }], {}],
    ['anthropic-messages', 'https://example.com/anthropic/v1/messages', 'list-secret', '/anthropic/v1/models?limit=1000',
      { data: [{ id: 'claude', display_name: 'Claude' }, { id: 'safe', display_name: 'echo list-secret' }] },
      [{ id: 'claude', label: 'Claude' }, { id: 'safe', label: 'safe' }], { 'anthropic-version': '2023-06-01', 'x-api-key': listingFixture }],
    ['google-gemini', 'https://example.com/v1beta', 'list-secret', '/v1beta/models?pageSize=1000',
      { models: [{ name: 'models/gemini', displayName: 'Gemini', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] }] }, [{ id: 'gemini', label: 'Gemini' }], { 'x-goog-api-key': listingFixture }],
  ];
  for (const [kind, baseUrl, apiKey, path, body, expected, headers] of cases) {
    await t.test(kind + ' ' + baseUrl, async st => {
      const requests = mockApi(st, { body });
      const signal = new AbortController().signal;
      const result = await fetchProviderModels({ store, provider: { kind, baseUrl }, apiKey, signal });
      assert.equal(result.ok, true);
      assert.deepEqual(result.models, expected);
      assert.doesNotMatch(JSON.stringify(result), /list-secret/);
      assert.equal(requests[0].url, new URL(path, baseUrl).href);
      assert.equal(requests[0].method, 'GET');
      assert.deepEqual(requests[0].headers, headers);
      assert.notEqual(requests[0].signal, signal);
    });
  }
});

test('API diagnostics are actionable and do not expose credentials or upstream content', async t => {
  const diagnosticFixture = ['test', 'secret'].join('-');
  const store = createStore(await dirFor(t), {});
  const provider = { kind: 'google-gemini', baseUrl: 'https://example.com/v1beta', model: 'gemini' };
  for (const [status, expected] of [
    [401, /API Key 不对或无权限/], [403, /API Key 不对或无权限/], [404, /请检查 Base URL 与模型 ID/],
    [429, /服务繁忙或额度用完/], [503, /服务返回异常/],
  ]) await t.test('HTTP ' + status, async st => {
    mockApi(st, { status, body: { error: 'test-secret' } });
    const result = await fetchProviderModels({ store, provider, apiKey: diagnosticFixture });
    assert.equal(result.code, 'PROVIDER_HTTP_ERROR');
    assert.match(result.message, expected);
    assert.doesNotMatch(JSON.stringify(result), /test-secret/);
  });
  for (const [error, expected] of [[new DOMException('test-secret', 'TimeoutError'), /请求超时/],
    [new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }), /连不上服务器/]]) {
    await t.test(error.name, async st => {
      mockApi(st, error);
      const result = await fetchProviderModels({ store, provider, apiKey: diagnosticFixture });
      assert.equal(result.code, 'PROVIDER_FAILED');
      assert.match(result.message, expected);
      assert.doesNotMatch(JSON.stringify(result), /test-secret/);
    });
  }
  const requests = mockApi(t, { body: {} });
  const vertex = await fetchProviderModels({ store, provider: { ...provider, baseUrl: 'https://aiplatform.googleapis.com/v1' }, apiKey: diagnosticFixture });
  assert.equal(vertex.code, 'VERTEX_LIST_UNSUPPORTED');
  assert.match(vertex.message, /请直接填模型 ID/);
  for (const kind of API_PROVIDER_KINDS) {
    const options = { store, provider: { ...provider, kind } };
    for (const result of [await fetchProviderModels(options), await testProvider({ ...options, settings: DEFAULT_SETTINGS })]) {
      assert.equal(result.code, 'PROVIDER_UNCONFIGURED');
      assert.equal(result.message, '还没有填写 API Key（本机 Ollama / LM Studio 可留空）');
    }
  }
  assert.equal(requests.length, 0);
});

test('API generated titles cannot echo the request key', async t => {
  const echoedFixture = [' echoed', 'key '].join('-');
  mockApi(t, { body: { choices: [{ message: { content: 'fix|echoed-key' } }] } });
  const store = createStore(await dirFor(t), {});
  const result = await testProvider({ store, settings: DEFAULT_SETTINGS, apiKey: echoedFixture,
    provider: { kind: 'openai-compatible', baseUrl: 'https://example.com/v1', model: 'mock' } });
  assert.equal(result.code, 'PROVIDER_OUTPUT_INVALID');
  assert.doesNotMatch(JSON.stringify(result), /echoed-key/);
});
