import assert from 'node:assert/strict';
import test from 'node:test';
import { extractHumanMessageText, isControlOnlyMessage } from '../src/core/agy-adapter.mjs';
import {
  TYPES, alignThemeToMessage, assembleSessionTitle, buildDynamicRetitlePrompt, buildFirstPrompt,
  classifyHeuristic, inferLocaleFromMessage, isFormattedPluginTitle, isRedundantTheme, parseTypeAndTheme, truncateUtf8,
} from '../src/core/title-engine.mjs';

test('all eight categories map to the expected emoji and English and Chinese labels', () => {
  const expected = [
    ['✨', '功能', 'Feature'], ['🎨', '设计', 'Design'], ['🐛', '修复', 'Fix'], ['⚡', '优化', 'Optimize'],
    ['🚀', '发布', 'Release'], ['🔍', '探索', 'Explore'], ['📝', '文档', 'Docs'], ['🔬', '研究', 'Research'],
  ];
  assert.equal(Object.keys(TYPES).length, 8);
  Object.keys(TYPES).forEach((type, index) => {
    const [icon, zh, en] = expected[index];
    assert.equal(assembleSessionTitle(type, '会话迁移', 'zh'), `${icon} ${zh}｜会话迁移`);
    assert.equal(assembleSessionTitle(type, 'Conversation migration', 'en'), `${icon} ${en}｜Conversation migration`);
    assert.deepEqual(parseTypeAndTheme(`${zh}│会话迁移`), { type, theme: '会话迁移' });
    assert.deepEqual(parseTypeAndTheme(`${en.toUpperCase()} | Migration`), { type, theme: 'Migration' });
  });
});

test('parses archived prefixes, quotes, numbering and emoji with DSH delimiters', () => {
  for (const separator of ['|', '｜', '│']) {
    assert.deepEqual(parseTypeAndTheme(`“1. 🐛 修复 ${separator} 「🎨 登录回调」”`), { type: 'fix', theme: '登录回调' });
  }
  assert.equal(parseTypeAndTheme('2026｜✨ Feature｜快捷搜索'), undefined);
  assert.equal(parseTypeAndTheme('fix|Cache|Explanation'), undefined);
  assert.equal(parseTypeAndTheme('fix||Cache'), undefined);
  assert.equal(parseTypeAndTheme('bugfix|Cache'), undefined);
  assert.equal(parseTypeAndTheme('fix|'), undefined);
  assert.equal(isFormattedPluginTitle('🐛 Fix｜Cache'), true);
  for (const title of ['🐛 Fix|Cache', '🐛 Feature｜Cache', '🐛 Fix｜Issue', '🐛 Fix｜Cache🎵', '🐛 Fix']) {
    assert.equal(isFormattedPluginTitle(title), false, title);
  }
});

test('rejects redundant themes, including bare and type-prefixed variants', () => {
  for (const theme of ['', '类型', '分类', '相关', '需求', '问题', '会话', '标题', '主题', '内容', '新功能', 'feature feature',
    'type', 'issue', 'session', 'title', 'NEW feature', 'Feature request', '功能相关']) {
    assert.equal(isRedundantTheme('feature', theme), true, theme);
    assert.equal(assembleSessionTitle('feature', theme, 'en'), undefined, theme);
  }
  assert.equal(isRedundantTheme('feature', '登录相关配置'), false);
});

test('rejects slash commands and standalone filler as title themes', () => {
  for (const theme of ['/compact', '「🎨 /clear」', '/plan 修复登录']) {
    assert.equal(parseTypeAndTheme(`Design｜${theme}`), undefined, theme);
    assert.equal(isRedundantTheme('design', theme), true, theme);
  }
  for (const theme of ['compact', 'clear', '继续。', 'ok', 'Thanks!', 'Thank you']) {
    assert.equal(isRedundantTheme('fix', theme), true, theme);
    assert.equal(assembleSessionTitle('fix', theme, 'auto'), undefined, theme);
  }
  for (const theme of ['登录相关配置', 'Fix CI', 'Cache eviction', 'Reset password']) {
    assert.equal(isRedundantTheme('fix', theme), false, theme);
  }
});

test('matches user language using the first 40 UTF-8 bytes for language mismatches', () => {
  const cases = [
    ['修复导入列表加载失败和输入校验的问题', 'Import validation', 'zh'],
    ['Change cache eviction policy after repeated misses', '缓存策略', 'en'],
    ['検索結果を絞り込むための新しい設定を追加する', 'Search options', 'ja'],
    ['Настройка подсистемы импорта данных', 'Import settings', 'ru'],
  ];
  for (const [user, model, locale] of cases) {
    assert.equal(inferLocaleFromMessage(user), locale);
    const aligned = alignThemeToMessage(model, user);
    assert.equal(aligned, truncateUtf8(user, 40).trimEnd());
    assert.ok(assembleSessionTitle('fix', model, 'auto', user).endsWith(aligned));
  }
});

test('fits entire title into 80 UTF-8 bytes without splitting code points', () => {
  const english = assembleSessionTitle('fix', 'a'.repeat(200), 'en');
  assert.equal(Buffer.byteLength(english), 80);
  assert.equal(english, '🐛 Fix｜' + 'a'.repeat(69));
  const chinese = assembleSessionTitle('feature', '导'.repeat(80), 'zh');
  assert.equal(Buffer.byteLength(chinese), 79);
  assert.match(chinese, /^✨ 功能｜导+$/);
  assert.equal(truncateUtf8('好😀a', 6), '好');
  assert.equal(truncateUtf8('好😀a', 7), '好😀');
});

test('heuristic categories and DSH-style prompt preservation', () => {
  for (const [text, type] of [
    ['Fix the reconnect crash', 'fix'], ['探索向量检索', 'explore'], ['编写 API 文档', 'docs'], ['设计会话面板', 'design'],
    ['优化首页查询', 'optimize'], ['Deploy the service', 'release'], ['Research model throughput', 'research'], ['Add search sorting', 'feature'],
  ]) {
    const result = classifyHeuristic(text);
    assert.equal(result.type, type);
    assert.equal(result.source, 'heuristic');
    assert.ok(result.theme.length);
  }
  const english = buildFirstPrompt('Add file search');
  assert.match(english.system, /Type｜Theme/);
  assert.match(english.system, /Keep the theme concise \(about 3 to 6 words\), not a full sentence\./);
  assert.match(english.user, /\[{"seq":1,"text":"Add file search"}\]/);
  const chinese = buildFirstPrompt('<USER_REQUEST>修复 OpenCode bug</USER_REQUEST><ADDITIONAL_METADATA>secret</ADDITIONAL_METADATA>');
  assert.match(chinese.system, /类型｜主题/);
  assert.match(chinese.system, /主题简短凝练，控制在 8～14 个字以内，只概括核心事项，不要写成完整长句。/);
  assert.match(chinese.user, /\[{"seq":1,"text":"修复 OpenCode bug"}\]/);
  assert.doesNotMatch(JSON.stringify(chinese), /USER_REQUEST|secret/);
  const dynamic = buildDynamicRetitlePrompt('✨ Feature｜Search', ['Add search', 'Thanks']);
  assert.match(dynamic.system, /exactly unchanged[\s\S]*Do not reword[\s\S]*materially change/);
  assert.match(dynamic.user, /"currentTitle":"✨ Feature｜Search"/);
});

test('heuristic removes XML, slash commands, markdown and conversational filler', () => {
  const result = classifyHeuristic('<USER_REQUEST> /antigravity-codex-commander 你好，请帮我研究一下 **OpenCode** 的 [指令验证](https://example.com)</USER_REQUEST><ADDITIONAL_METADATA>metadata</ADDITIONAL_METADATA>');
  assert.equal(result.theme, 'OpenCode 的 指令验证');
  assert.doesNotMatch(result.theme, /USER_REQUEST|antigravity-codex-commander|metadata|[<>/`*]/);
  assert.equal(alignThemeToMessage('OpenCode 指令验证', '<USER_REQUEST>修复 OpenCode bug</USER_REQUEST>'), 'OpenCode 指令验证');
});

test('slash task modes share task extraction across heuristics, locale and both model prompts', () => {
  for (const mode of ['goal', 'plan', 'boost', 'teamwork', 'swarm', 'grill-me', 'learn', 'example.skill:review']) {
    const task = '修复登录回调';
    const raw = `<ADDITIONAL_METADATA><USER_REQUEST>hidden</USER_REQUEST></ADDITIONAL_METADATA><USER_REQUEST>/${mode}\n${task}</USER_REQUEST>`;
    assert.equal(extractHumanMessageText(raw), task);
    assert.equal(isControlOnlyMessage(raw), false);
    assert.deepEqual(classifyHeuristic(raw), classifyHeuristic(task));
    assert.deepEqual(buildFirstPrompt(raw), buildFirstPrompt(task));
    assert.deepEqual(buildDynamicRetitlePrompt('🐛 修复｜登录', [raw, '/compact', '/goal']),
      buildDynamicRetitlePrompt('🐛 修复｜登录', [task]));
    assert.equal(alignThemeToMessage('Wrong language', raw), task);
  }
  for (const command of ['/goal', '/plan /review', '/compact please shorten', '/clear', '<USER_REQUEST>/STATUS</USER_REQUEST>']) {
    assert.equal(isControlOnlyMessage(command), true);
    assert.equal(extractHumanMessageText(command), '');
  }
  assert.equal(extractHumanMessageText('/goal /plan Fix login'), 'Fix login');
  assert.equal(extractHumanMessageText('/go:debug /workspace/example/repo needs cleanup'), '/workspace/example/repo needs cleanup');
});

test('first and dynamic title prompts preserve slash-prefixed task subjects', () => {
  for (const [input, body] of [
    ['/goal /tmp 不要删除', '/tmp 不要删除'],
    [' /goal /tmp', '/tmp'],
    ['/plan /help 文档补充示例', '/help 文档补充示例'],
  ]) {
    assert.equal(isControlOnlyMessage(input), false);
    assert.equal(extractHumanMessageText(input), body);
    const first = buildFirstPrompt(input);
    assert.equal(JSON.parse(first.user.split('\n').at(-1))[0].text, body);
    assert.equal(JSON.parse(buildDynamicRetitlePrompt('📝 Docs｜Examples', [input]).user).messages[0].text, body);
    assert.ok(classifyHeuristic(input).theme);
  }
});

test('dynamic prompts use earlier Chinese messages or the Chinese title for English follow-ups', () => {
  for (const [title, messages] of [
    ['🐛 Fix｜Login callback', ['修复登录回调', 'retry CI']],
    ['🐛 修复｜登录回调', ['PR #12', 'retry CI']],
  ]) {
    const prompt = buildDynamicRetitlePrompt(title, messages);
    assert.match(prompt.system, /^为编程助手会话生成标题/);
    assert.match(prompt.system, /Ignore session control commands.*\/compact.*\/clear.*context compaction notices.*Thanks and 继续/);
    assert.match(prompt.system, /Change the title only when the messages materially change or expand the main topic/);
    assert.equal(JSON.parse(prompt.user).currentTitle, title);
  }
});
