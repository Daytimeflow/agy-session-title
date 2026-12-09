const slashPrefix = /^\/([A-Za-z0-9_.:-]+)(?=\s|$)/;
const controlCommands = new Set([
  'compact', 'clear', 'reset', 'new', 'help', 'status', 'cost', 'context', 'history', 'model', 'undo', 'exit', 'quit',
]);
const taskCommands = new Set(['goal', 'plan', 'boost', 'teamwork', 'swarm', 'grill-me', 'learn', 'review']);

export function analyzeHumanInput(raw) {
  if (typeof raw !== 'string') return { text: '', controlOnly: false };
  // Remove host/system metadata before looking for the user's request wrappers.
  const visible = raw.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const requests = [...visible.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi)];
  const parts = (requests.length ? requests.map(match => match[1]) : [visible])
    .map(part => part.replace(/<\/?USER_REQUEST\s*>/gi, '').trim());
  const text = parts.map(part => {
    const first = slashPrefix.exec(part);
    if (!first) return part;
    if (controlCommands.has(first[1].toLowerCase())) return '';
    let body = part.slice(first[0].length).trimStart();
    for (let prefix; (prefix = slashPrefix.exec(body)) && taskCommands.has(prefix[1].toLowerCase());) {
      body = body.slice(prefix[0].length).trimStart();
    }
    // A control word after a task command can be the subject of the task.
    const bareCommand = /^\/([A-Za-z0-9_.:-]+)$/.exec(body);
    if (bareCommand && controlCommands.has(bareCommand[1].toLowerCase())) return '';
    return body;
  }).filter(Boolean).join('\n');
  return { text, controlOnly: !text && parts.some(part => slashPrefix.test(part)) };
}

export const extractHumanMessageText = raw => analyzeHumanInput(raw).text;
export const isControlOnlyMessage = raw => !extractHumanMessageText(raw);

export function isChildConversation(value) {
  return [value, value?.metadata].some(item => item && Boolean(
    item.parentConversationId || item.parent_conversation_id || item.nested === true
    || item.nestingDepth > 0 || item.nesting_depth > 0,
  ));
}

export function isBusyStop(event) {
  return Boolean(event.continuationActive || event.continuation_active
    || event.fullyIdle === false || event.fully_idle === false);
}

export function isAbortedStop(event) {
  return ['ERROR', 'USER_CANCELED'].includes(String(event.terminationReason ?? event.termination_reason).toUpperCase());
}
