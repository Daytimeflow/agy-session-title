import { extractHumanMessageText } from './agy-adapter.mjs';

export const TYPES = Object.freeze({
  feature:  { emoji: '✨', zh: '功能', en: 'Feature' },
  design:   { emoji: '🎨', zh: '设计', en: 'Design' },
  fix:      { emoji: '🐛', zh: '修复', en: 'Fix' },
  optimize: { emoji: '⚡', zh: '优化', en: 'Optimize' },
  release:  { emoji: '🚀', zh: '发布', en: 'Release' },
  explore:  { emoji: '🔍', zh: '探索', en: 'Explore' },
  docs:     { emoji: '📝', zh: '文档', en: 'Docs' },
  research: { emoji: '🔬', zh: '研究', en: 'Research' },
});

const aliases = [
  ...Object.entries(TYPES).flatMap(([type, { zh, en }]) => [[type, type], [zh, type], [en.toLowerCase(), type]]),
  ['documentation', 'docs'], ['optimization', 'optimize'], ['optimise', 'optimize'],
];
const typeAliases = new Map(aliases);
const separator = /[|｜│]/;
const pictographs = /\p{Extended_Pictographic}(?:[\uFE0E\uFE0F\p{Emoji_Modifier}\u200D]|\p{Extended_Pictographic})*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3/gu;
const quotes = /["'“”‘’「」『』`]/g;
const generic = [
  '类型', '分类', '相关', '需求', '问题', '会话', '标题', '主题', '内容', '任务',
  'type', 'category', 'related', 'request', 'issue', 'session', 'title', 'topic', 'content', 'task',
];
const noiseThemes = new Set([
  'compact', 'clear', 'reset', 'new', 'help', 'status', 'cost', 'context', 'history', 'model', 'undo', 'exit', 'quit',
  'continue', 'thanks', 'thankyou', 'ok', 'okay', 'yes', '继续', '好的', '谢谢', '收到', '明白',
]);

function stripLeadingNoise(value) {
  return value
    .replace(/^[\s"'“”‘’「」『』`]+|[\s"'“”‘’「」『』`]+$/g, '')
    .replace(/^(?:(?:\d{4}(?=\s|$)|\d+[.、)．:：-]|\d+\s|\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}\u200D]*)\s*)+/u, '')
    .trim();
}

export function cleanTheme(value) {
  return stripLeadingNoise(value)
    .replace(pictographs, '')
    .replace(quotes, '')
    .replace(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b|\d{4}年\d{1,2}月\d{1,2}日?/g, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseTypeAndTheme(raw) {
  if (typeof raw !== 'string') return undefined;
  const parts = raw.trim().split(separator).map(stripLeadingNoise);
  if (parts.length !== 2) return undefined;
  const type = typeAliases.get(parts[0]?.toLowerCase());
  const theme = cleanTheme(parts[1] ?? '');
  if (parts[1].startsWith('/') || theme.startsWith('/')) return undefined;
  return type && theme ? { type, theme } : undefined;
}

function compactToken(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s·.\-_/]+/g, '');
}

export function isRedundantTheme(type, theme) {
  const original = (theme ?? '').trim();
  const clean = cleanTheme(original);
  if (original.startsWith('/') || clean.startsWith('/')) return true;
  const token = compactToken(clean);
  if (noiseThemes.has(token.replace(/[\p{P}\p{S}]/gu, ''))) return true;
  if (!token || generic.includes(token)) return true;
  const kind = typeAliases.get(type.toLowerCase());
  const labels = kind ? aliases.filter(([, key]) => key === kind).map(([label]) => label) : [type];
  return labels.map(compactToken).filter(Boolean).some(label =>
    [label, `新${label}`, `new${label}`].includes(token)
    || generic.some(suffix => token === label + suffix)
    || (token.length % label.length === 0 && token === label.repeat(token.length / label.length)));
}

export function inferLocaleFromMessage(value) {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value ?? '')) return 'ja';
  if (/\p{Script=Cyrillic}/u.test(value ?? '')) return 'ru';
  if (/\p{Script=Han}/u.test(value ?? '')) return 'zh';
  if (/[A-Za-z]/.test(value ?? '')) return 'en';
}

export function truncateUtf8(value, maxBytes = 80) {
  let bytes = 0;
  let end = 0;
  for (const character of value) {
    bytes += Buffer.byteLength(character);
    if (bytes > maxBytes) break;
    end += character.length;
  }
  return value.slice(0, end);
}

function compactMessage(message, maxBytes = 40) {
  return truncateUtf8(message.replace(/\s+/g, ' ').trim(), maxBytes).trimEnd();
}

export function alignThemeToMessage(theme, userMessage) {
  userMessage = extractHumanMessageText(userMessage);
  const language = inferLocaleFromMessage(userMessage);
  const themeLanguage = inferLocaleFromMessage(theme);
  if (language && themeLanguage && language !== themeLanguage) return compactMessage(userMessage);
  return theme;
}

export function assembleSessionTitle(type, theme, locale = 'auto', userMessage, maxBytes = 80) {
  if (typeof type !== 'string' || typeof theme !== 'string' || separator.test(theme)) return undefined;
  const kind = typeAliases.get(stripLeadingNoise(type).toLowerCase());
  if (!kind || isRedundantTheme(kind, theme)) return undefined;
  const language = locale === 'auto' ? inferLocaleFromMessage(userMessage ? extractHumanMessageText(userMessage) : theme) : locale;
  const labels = TYPES[kind];
  const prefix = `${labels.emoji} ${labels[language === 'zh' || language === 'ja' ? 'zh' : 'en']}｜`;
  const aligned = cleanTheme(alignThemeToMessage(theme, userMessage)).replace(/[|｜│]/g, ' ').replace(/\s+/g, ' ');
  const fitted = truncateUtf8(aligned, maxBytes - Buffer.byteLength(prefix)).trim();
  return isRedundantTheme(kind, fitted) ? undefined : prefix + fitted;
}

export function isFormattedPluginTitle(title) {
  if (typeof title !== 'string') return false;
  const parts = parseTypeAndTheme(title);
  if (!parts || isRedundantTheme(parts.type, parts.theme)) return false;
  const labels = TYPES[parts.type];
  return ['zh', 'en'].some(locale => title === `${labels.emoji} ${labels[locale]}｜${parts.theme}`);
}

const categoryPatterns = [
  ['fix', /修复|故障|报错|崩溃|异常|错误|排查|\b(?:fix|bugs?|error|crash|debug|broken)\b/i],
  ['design', /设计|界面|原型|布局|视觉|交互|\b(?:design|layout|mockup|prototype|redesign)\b/i],
  ['docs', /文档|说明书|手册|教程|\b(?:docs?|documentation|readme|handbook|tutorial|guide)\b/i],
  ['optimize', /优化|性能|加速|重构|\b(?:optimi[sz]e|performance|speed up|refactor)\b/i],
  ['release', /发布|部署|上线|打包|\b(?:release|deploy|publish|rollout)\b/i],
  ['research', /研究|调研|对比|趋势|\b(?:research|compare|benchmark|survey)\b/i],
  ['explore', /探索|了解|是什么|怎么|如何|\b(?:explore|understand|what is|how (?:to|does|can))\b/i],
];

export function classifyHeuristic(userMessage = '') {
  const cleaned = extractHumanMessageText(userMessage)
    .replace(/^\s*(?:\/[\w-]+(?:\s+|$))+/u, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '');
  const type = categoryPatterns.find(([, pattern]) => pattern.test(cleaned))?.[0] ?? 'feature';
  const phrase = cleaned.split(/[\n。！？!?;；]/).find(line => line.trim()) ?? '';
  const compact = cleanTheme(phrase.replace(/[|｜│]/g, ' '));
  const specific = compact
    .replace(/^(?:(?:你好|您好|请(?:帮我)?|帮我|我想(?:要)?|能否|麻烦|研究一下|看看|please\b|(?:can|could) you\b)[\s，,:：]*)+/i, '')
    .replace(/^(?:修复|修一下|排查|设计|编写|整理|优化|部署|研究|探索|实现|添加|增加|(?:fix|design|write|optimi[sz]e|deploy|research|explore|implement|add|build)\b)\s*/i, '')
    .replace(/^(?:the|a|an)\s+/i, '');
  const theme = compactMessage(isRedundantTheme(type, specific) ? compact : specific);
  return { type, theme, source: 'heuristic' };
}

const zhSystem = '为编程助手会话生成标题。\n只输出一行，恰好两段：类型｜主题\n类型必须是其中一个：功能、设计、修复、优化、发布、探索、文档、研究\n主题必须是具体事项，不能重复类型，不要写类型名或空主题。不要写日期或表情，不要引号、前缀、解释或 Markdown。\n主题简短凝练，控制在 8～14 个字以内，只概括核心事项，不要写成完整长句。\n主题使用用户消息的语言。';
const enSystem = 'Generate a title for a coding-assistant conversation.\nOutput exactly one line with two parts: Type｜Theme\nType must be one of: Feature, Design, Fix, Optimize, Release, Explore, Docs, Research\nThe theme must be a concrete subject and must not repeat the type. Do not write dates, emoji, quotes, prefixes, explanations, or Markdown.\nKeep the theme concise (about 3 to 6 words), not a full sentence.\nWrite the theme in the language of the user message.';
const chineseTemplate = message => ['zh', 'ja'].includes(inferLocaleFromMessage(message));

export function buildFirstPrompt(userMessage) {
  const message = extractHumanMessageText(userMessage);
  const zh = chineseTemplate(message);
  return { system: zh ? zhSystem : enSystem,
    user: (zh ? '根据这条用户消息生成会话标题。只返回“类型｜主题”一行，不要第三段，不要重复主题。\n'
      : 'Generate a conversation title from this user message. Return only one Type｜Theme line. Do not add a third part or repeat the theme.\n')
      + JSON.stringify([{ seq: 1, text: truncateUtf8(message, 4096) }]) };
}

export function buildDynamicRetitlePrompt(currentTitle, messages) {
  const cleaned = messages.map(extractHumanMessageText).filter(Boolean);
  const preservation = 'An existing title is supplied as currentTitle. If it still accurately describes the main topic or task, return it exactly unchanged. Follow-up questions and additional details within the same topic do not by themselves justify a title change. Ignore session control commands (such as /compact and /clear), context compaction notices, and polite acknowledgements or requests to continue (such as Thanks and 继续). Do not reword, polish, shorten, or replace synonyms in an adequate title. Keeping its exact wording takes priority over the target length. Change the title only when the messages materially change or expand the main topic or task so that the existing title is no longer accurate.';
  const zh = chineseTemplate(cleaned.join('\n')) || chineseTemplate(currentTitle);
  return { system: `${zh ? zhSystem : enSystem}\n${preservation}`,
    user: JSON.stringify({ currentTitle, messages: cleaned.map((message, index) => ({ seq: index + 1, text: truncateUtf8(message, 1400) })) }) };
}
