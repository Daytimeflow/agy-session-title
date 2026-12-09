import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PluginError, assertConversationId, automaticPolicy, errorDetails, observeTitle, parseSettingsPatch, recordFor } from './store.mjs';
import { extractHumanMessageText, isBridgeIssue, isControlOnlyMessage, normalizeMessageWhitespace, readUserMessages } from './agy-adapter.mjs';
import { isAbortedStop, isBusyStop, isChildConversation } from './conversation-input.mjs';
import {
  assembleSessionTitle, isFormattedPluginTitle, parseTypeAndTheme, truncateUtf8,
} from './title-engine.mjs';
import { discoverProviderCatalog, fetchProviderModels, heuristicSuggestion, suggestTitle, testProvider as runProviderTest } from './provider.mjs';

const now = () => new Date().toISOString();
const recentBatch = state => state.backups.findLast(batch => !batch.rolledBackAt);
const summary = batch => batch && ({
  id: batch.id,
  createdAt: batch.createdAt,
  count: batch.items.filter(item => ['applied', 'pending'].includes(item.status)).length,
});
const skip = (reason, title, locked = false) => ({ updated: false, reason, title, locked });
const isFirstTitle = (record, formatted = false) => !formatted && !record?.generatedTitle && record?.source !== 'restore';
const alreadyEvaluated = (record, conversation, turns) => record?.lastEvaluatedTurn === turns
  && (record.source === 'restore' || (record.lastEvaluatedTitle ?? record.generatedTitle ?? record.lastSeenTitle) === conversation.title);

function isNativeFirstAnnotation(conversation, firstMessage) {
  const title = normalizeMessageWhitespace(conversation.annotationTitle);
  if (title === normalizeMessageWhitespace(conversation.nativeTitle)) return true;
  const preview = title.replace(/(?:\.{3}|…)+$/, '').trimEnd();
  return Boolean(preview && [firstMessage, extractHumanMessageText(firstMessage)]
    .some(message => normalizeMessageWhitespace(message).startsWith(preview)));
}

function titleHistory(record, conversation) {
  if (record?.previousTitles?.length) return record.previousTitles;
  if (record?.generatedTitle && ['llm', 'heuristic', 'batch'].includes(record.source)
    && typeof record.originalTitle === 'string' && record.originalTitle !== conversation.title) {
    return [{ title: record.originalTitle, annotationTitle: '', updatedAt: record.updatedAt }];
  }
  return [];
}

export function createTitleService({ store, adapter, env = process.env }) {
  function activeId(id) {
    return assertConversationId(id ?? env.ANTIGRAVITY_CONVERSATION_ID);
  }

  async function getMessages(id, firstOnly = false) {
    return readUserMessages(adapter.transcriptFor(id), { firstOnly, keepOriginal: true });
  }

  function isActiveSession({ record, turns, firstCreatedAt }) {
    if (record?.historical) return false;
    if (turns === 1 || record?.autoTitlePending || record?.historical === false) return true;
    if (typeof firstCreatedAt !== 'string') return false;
    const firstTurn = Date.parse(firstCreatedAt);
    if (!Number.isFinite(firstTurn)) return false;
    const trackingSince = store.getTrackingSince();
    return trackingSince !== undefined && firstTurn >= Date.parse(trackingSince);
  }

  async function markAutoTitlePending(id, code) {
    await store.withWrite(() => {
      const state = store.getState();
      const current = recordFor(state, id);
      if (!current?.generatedTitle && !current?.lockedByUser && current?.source !== 'restore') {
        state.conversations[id] = { ...current, historical: false, autoTitlePending: true, lastErrorCode: code, updatedAt: now() };
        store.saveState(state);
      }
    });
  }

  function currentRecord(previous, conversation, settings) {
    if (previous?.pending) {
      const { target, after, before } = previous.pending;
      if (conversation.annotationTitle === target) previous = after;
      else if (previous.autoTitlePending) {
        // Keep the retry marker when reconciling a failed first-title write.
        const { historical, autoTitlePending, lastErrorCode, updatedAt } = previous;
        previous = { ...before, historical, autoTitlePending, lastErrorCode, updatedAt };
      } else previous = before;
    }
    return observeTitle(previous, conversation, settings);
  }

  function observed(state, conversation, settings) {
    const id = conversation.conversationId;
    const record = currentRecord(recordFor(state, id), conversation, settings);
    if (record) state.conversations[id] = record;
    else delete state.conversations[id];
    return record;
  }

  function stageTitle(state, id, title, after) {
    const before = recordFor(state, id);
    state.conversations[id] = { ...before, pending: { target: title, after: after ?? null, before: before ?? null } };
    store.saveState(state);
  }

  async function finishTitle(conversation, title, after, onCommit) {
    const updated = await adapter.updateConversation(conversation, title);
    await store.withWrite(() => {
      const state = store.getState();
      const id = conversation.conversationId;
      if (after) state.conversations[id] = { ...after, lastSeenTitle: updated.title };
      else delete state.conversations[id];
      onCommit?.(state);
      store.saveState(state);
    });
    return updated;
  }

  function observeAndSave(state, conversation, settings) {
    const previous = recordFor(state, conversation.conversationId);
    const record = observed(state, conversation, settings);
    if (previous || record) store.saveState(state);
    return record;
  }

  async function readObserved(id) {
    return store.withTitleLock(id, async () => {
      const conversation = await adapter.getConversation(id);
      if (isChildConversation(conversation)) return { conversation };
      return store.withWrite(() => ({
        conversation, record: observeAndSave(store.getState(), conversation, store.getSettings()),
      }));
    });
  }

  function generatedRecord(previous, conversation, title, source, metadata = {}) {
    const previousTitles = [...titleHistory(previous, conversation)];
    const snapshot = { title: conversation.title, annotationTitle: conversation.annotationTitle ?? '', updatedAt: now() };
    const last = previousTitles.at(-1);
    if (last?.title !== snapshot.title || last?.annotationTitle !== snapshot.annotationTitle) previousTitles.push(snapshot);
    return {
      generatedTitle: title,
      originalTitle: previous?.originalTitle ?? conversation.title,
      previousTitles: previousTitles.slice(-5),
      lastSeenTitle: title,
      lockedByUser: Boolean(previous?.lockedByUser),
      updatedAt: now(),
      source,
      ...metadata,
    };
  }

  async function getTitleStatus({ conversationId } = {}) {
    const settings = store.getSettings();
    const id = conversationId ?? env.ANTIGRAVITY_CONVERSATION_ID;
    if (id) assertConversationId(id);
    let conversation;
    let record;
    let ls;
    try {
      if (id) {
        ({ conversation, record } = await readObserved(id));
      } else {
        await adapter.listConversations(1);
      }
      ls = { connected: true };
    } catch (error) {
      ls = { connected: false, ...errorDetails(error) };
      if (id) {
        record = recordFor(store.getState(), id);
        const { conversations, ...diagnostics } = await adapter.localConversations(100, { withDiagnostics: true });
        Object.assign(ls, diagnostics);
        conversation = conversations.find(row => row.conversationId === id);
      }
    }
    return {
      conversationId: id ?? null,
      title: conversation?.title ?? record?.lastSeenTitle ?? null,
      formatted: isFormattedPluginTitle(conversation?.title ?? record?.lastSeenTitle),
      locked: Boolean(record?.lockedByUser),
      source: record?.source ?? null,
      settings: store.settingsView(settings),
      worker: store.getWorkerStatus(),
      ls,
      ...(!id && { hint: 'Pass the active conversationId or use the CLI inside run_command.' }),
    };
  }

  async function setSessionTitle({ conversationId, type, theme, userMessage, force = false }, context = {}) {
    const id = activeId(conversationId);
    if (!force && typeof userMessage === 'string' && isControlOnlyMessage(userMessage)) return skip('CONTROL_COMMAND');
    const messages = context.messages ?? await getMessages(id);
    if (!force && messages.lastInputWasControl) return skip('CONTROL_COMMAND');
    if (!force && !messages.turns) return skip('TRANSCRIPT_UNAVAILABLE');
    return store.withTitleLock(id, async () => {
      function prepare(conversation) {
        if (isChildConversation(conversation)) return skip('CHILD_CONVERSATION', conversation.title);
        const settings = store.getSettings();
        const state = store.getState();
        const record = observeAndSave(state, conversation, settings);
        if (record?.lockedByUser) return skip('LOCKED', conversation.title, true);
        const activeSession = context.activeSession ?? isActiveSession({ ...messages, record });
        if (!force) {
          const expected = context.expectedConversation;
          const changedAnnotation = expected && expected.annotationTitle !== conversation.annotationTitle;
          if (expected && (expected.title !== conversation.title || changedAnnotation)) {
            if (!record?.generatedTitle && changedAnnotation && conversation.annotationTitle
              && conversation.annotationTitle !== record?.acknowledgedTitle && settings.lockUserEditedTitle
              && !isNativeFirstAnnotation(conversation, messages.messages[0])) {
              // The live annotation changed after the worker read it, even though
              // this conversation may not have a plugin title to compare against.
              state.conversations[id] = { ...record, lastSeenTitle: conversation.title, lockedByUser: true, updatedAt: now() };
              store.saveState(state);
              return skip('LOCKED', conversation.title, true);
            }
            return skip('TITLE_CHANGED', conversation.title);
          }
          const formatted = isFormattedPluginTitle(conversation.title);
          if (context.firstTitleOnly && !isFirstTitle(record, formatted)) return skip('FIRST_TITLE_ONLY', conversation.title);
          const reason = automaticPolicy({
            settings, record, formatted, turns: messages.turns, mode: context.mode ?? 'zero-config', activeSession,
          });
          if (reason) return skip(reason, conversation.title);
          if (alreadyEvaluated(record, conversation, messages.turns)) {
            return skip('ALREADY_EVALUATED', conversation.title);
          }
        }
        const message = userMessage ?? (record?.generatedTitle
          ? messages.messages.join('\n') || conversation.title
          : messages.messages[0]);
        const title = assembleSessionTitle(type, theme, settings.locale, message, settings.maxBytes);
        if (!title) throw new PluginError('INVALID_TITLE', 'Use a supported type and a specific, non-redundant theme that fits the configured title limit.');
        if (title === conversation.title) return skip('UNCHANGED', title);
        const source = context.source ?? (force ? 'manual' : 'llm');
        const after = generatedRecord(record, conversation, title, source,
          { ...(force && { lockedByUser: true }), historical: record?.historical ?? !activeSession,
            lastEvaluatedTurn: messages.turns });
        stageTitle(state, id, title, after);
        return { title, after, source, conversation };
      }

      let prepared;
      if (context.expectedConversation) {
        // Read after acquiring the state write lock so a long wait for a competing
        // writer cannot leave stale annotations between validation and staging.
        prepared = await store.withWrite(async () =>
          prepare(await adapter.getConversation(id, { signal: AbortSignal.timeout(1500) })));
      } else {
        const conversation = await adapter.getConversation(id);
        prepared = await store.withWrite(() => prepare(conversation));
      }
      if (!prepared.after) return prepared;
      const { title, after, source, conversation } = prepared;
      await finishTitle(conversation, title, after);
      return { updated: true, conversationId: id, title, source, locked: after.lockedByUser };
    });
  }

  async function toggleLock({ conversationId, locked }) {
    const id = activeId(conversationId);
    return store.withTitleLock(id, async () => {
      let conversation;
      try {
        conversation = await adapter.getConversation(id);
      } catch (error) {
        if (!locked) throw error;
      }
      return store.withWrite(() => {
        const state = store.getState();
        if (conversation) observed(state, conversation, store.getSettings());
        const record = recordFor(state, id);
        const title = conversation?.title ?? record?.lastSeenTitle;
        state.conversations[id] = {
          ...record, lastSeenTitle: title, updatedAt: now(), lockedByUser: locked,
          ...(locked ? {} : { acknowledgedTitle: conversation.annotationTitle }),
        };
        store.saveState(state);
        return { conversationId: id, title, locked };
      });
    });
  }

  async function restorePreviousTitle({ conversationId, expectedTitle }) {
    const id = activeId(conversationId);
    return store.withTitleLock(id, async () => {
      const conversation = await adapter.getConversation(id);
      const messages = await getMessages(id).catch(() => undefined);
      const after = await store.withWrite(() => {
        const state = store.getState();
        const record = observeAndSave(state, conversation, store.getSettings());
        if (record?.lockedByUser) throw new PluginError('LOCKED', '请先解锁会话，再恢复标题。');
        if (expectedTitle !== undefined && expectedTitle !== conversation.title) {
          throw new PluginError('TITLE_CHANGED', '标题已变化，请刷新列表后再恢复。');
        }
        const previousTitles = [...titleHistory(record, conversation)].slice(-5);
        const target = previousTitles.pop();
        if (!target) throw new PluginError('NO_PREVIOUS_TITLE', '这条会话没有可恢复的标题。');
        const after = {
          ...record,
          source: 'restore',
          updatedAt: now(),
          lastSeenTitle: target.title,
          lastEvaluatedTurn: messages?.turns,
          generatedTitle: isFormattedPluginTitle(target.title) ? target.title : '',
          acknowledgedTitle: target.annotationTitle ?? '',
          lockedByUser: false,
          previousTitles,
        };
        stageTitle(state, id, after.acknowledgedTitle, after);
        return after;
      });
      const updated = await finishTitle(conversation, after.acknowledgedTitle, after);
      return { restored: true, conversationId: id, title: updated.title, previousTitle: after.previousTitles.at(-1)?.title ?? null };
    });
  }

  async function describeConversation(row, state, settings, connected) {
    const { messages } = await getMessages(row.conversationId, true);
    if (!row.title?.trim() && !messages.length) return null;
    const previous = recordFor(state, row.conversationId);
    const record = connected ? currentRecord(previous, row, settings) : previous;
    const suggestion = heuristicSuggestion(settings, messages[0]);
    return {
      conversationId: row.conversationId, title: row.title, formatted: isFormattedPluginTitle(row.title),
      locked: Boolean(record?.lockedByUser), updatedAt: row.updatedAt,
      previousTitle: titleHistory(record, row).at(-1)?.title ?? null,
      firstUserMessage: truncateUtf8(normalizeMessageWhitespace(extractHumanMessageText(messages[0])), 240),
      suggestedTitle: suggestion.title ?? null, source: suggestion.source,
    };
  }

  async function dashboard() {
    const settings = store.getSettings();
    let rows;
    let ls;
    try {
      rows = await adapter.listConversations(50);
      ls = { connected: true };
    } catch (error) {
      const { conversations, ...diagnostics } = await adapter.localConversations(50, { withDiagnostics: true });
      rows = conversations;
      ls = { connected: false, ...errorDetails(error), ...diagnostics };
    }
    rows = rows.filter(row => !isChildConversation(row));
    const state = store.getState();
    const conversations = (await Promise.all(rows.map(row => describeConversation(row, state, settings, ls.connected)))).filter(Boolean);
    return { settings: store.settingsView(settings), providerCatalog: await discoverProviderCatalog({ env }), conversations, lastBatch: summary(recentBatch(state)) ?? null, worker: store.getWorkerStatus(), ls };
  }

  async function withValidatedProvider(provider, apiKey, action) {
    const started = Date.now();
    try {
      const validated = parseSettingsPatch({ backgroundProvider: provider }).backgroundProvider;
      if (!validated) throw new PluginError('PROVIDER_UNCONFIGURED', 'Choose a model provider.');
      if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey.length > 16384 || /[\r\n]/.test(apiKey))) {
        throw new PluginError('INVALID_API_KEY', 'Use a single-line API key.');
      }
      return await action(validated);
    } catch (error) {
      return { ok: false, durationMs: Date.now() - started, ...errorDetails(error) };
    }
  }

  function testProvider({ provider, apiKey, sampleMessage }) {
    return withValidatedProvider(provider, apiKey, validated =>
      runProviderTest({ store, settings: store.getSettings(), provider: validated, apiKey, sampleMessage }));
  }

  function fetchApiModels({ provider, apiKey }) {
    return withValidatedProvider(provider, apiKey, validated =>
      fetchProviderModels({ store, provider: validated, apiKey }));
  }

  function checkHistory(settings) {
    if (!settings.enabled) throw new PluginError('DISABLED', 'Enable Session Title to organize history.');
  }

  async function previewHistory({ filter = 'unformatted', useModel = false, offset = 0, limit = useModel ? 8 : 50, conversationIds } = {}) {
    const settings = store.getSettings();
    checkHistory(settings);
    let ls = { connected: true };
    let candidates, page, unformattedCount;
    if (conversationIds !== undefined) {
      const state = store.getState();
      let localRows;
      page = [];
      for (const value of conversationIds) {
        const id = assertConversationId(value);
        let row;
        let connected = true;
        try {
          row = await adapter.getConversation(id);
        } catch (error) {
          if (error.code === 'LS_HTTP_ERROR' && error.status === 404) continue;
          if (!isBridgeIssue(error.code)) throw error;
          connected = false;
          localRows ??= await adapter.localConversations(50, { withDiagnostics: true });
          const { conversations, ...diagnostics } = localRows;
          ls = { connected, ...errorDetails(error), ...diagnostics };
          row = conversations.find(item => item.conversationId === id);
        }
        if (row && !isChildConversation(row)) {
          const described = await describeConversation(row, state, settings, connected);
          if (described) page.push(described);
        }
      }
      candidates = page.map(item => item.conversationId);
      offset = 0;
      limit = page.length;
      unformattedCount = page.filter(row => !row.formatted && !row.locked).length;
    } else {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new PluginError('INVALID_PAGINATION', 'Use a non-negative integer offset and a limit between 1 and 50.');
      }
      const data = await dashboard();
      ls = data.ls;
      unformattedCount = data.conversations.filter(row => !row.formatted && !row.locked).length;
      const rows = data.conversations.filter(row => !row.locked && (filter === 'all' || !row.formatted));
      candidates = [...new Set(rows.map(row => row.conversationId))];
      const byId = new Map(rows.map(row => [row.conversationId, row]));
      page = candidates.slice(offset, offset + limit).map(id => byId.get(id));
    }
    const items = [];
    for (let index = 0; index < page.length; index += 4) {
      const chunk = await Promise.all(page.slice(index, index + 4).map(async row => {
        let result;
        if (row.locked) {
          return { ...row, suggestedTitle: null, changed: false };
        }
        if (useModel) {
          const transcript = await getMessages(row.conversationId);
          const messages = transcript.messages.length || row.formatted || !row.title?.trim()
            ? transcript.messages : [row.title];
          result = await suggestTitle({
            store, settings, messages,
            useModel: true, currentTitle: row.formatted ? row.title : undefined,
            signal: AbortSignal.timeout(25_000),
          });
        } else {
          result = { title: row.suggestedTitle, source: 'heuristic' };
        }
        return { ...row, suggestedTitle: result.title ?? null, source: result.source,
          changed: Boolean(result.title && result.title !== row.title),
          ...(result.providerError && { providerError: result.providerError }) };
      }));
      items.push(...chunk);
    }
    return { items, totalCandidates: candidates.length, offset, limit, hasMore: conversationIds === undefined && offset + limit < candidates.length,
      ls, unformattedCount, ...(conversationIds === undefined && { candidateIds: candidates }),
      ...(useModel && { modelSuccessCount: items.filter(row => row.source === 'llm').length,
        modelFailureCount: items.filter(row => !row.locked && row.source !== 'llm').length }) };
  }

  async function applyRetitles({ items }) {
    if (new Set(items.map(item => item.conversationId)).size !== items.length) {
      throw new PluginError('DUPLICATE_CONVERSATION', 'Include each conversation once per batch.');
    }
    return store.withBatchLock(async () => {
      checkHistory(store.getSettings());
      const batch = { id: randomUUID(), createdAt: now(), items: [] };
      const results = [];
      let batchId = null;
      for (const { conversationId: id, title, expectedTitle } of items) {
        try {
          const result = await store.withTitleLock(id, async () => {
            const row = await adapter.getConversation(id);
            const after = await store.withWrite(() => {
              const settings = store.getSettings();
              checkHistory(settings);
              if (!isFormattedPluginTitle(title) || Buffer.byteLength(title) > settings.maxBytes) {
                throw new PluginError('INVALID_TITLE', 'Use the full standard title and keep it within the configured byte limit.');
              }
              if (isChildConversation(row)) throw new PluginError('CHILD_CONVERSATION', 'Child conversations are excluded from history cleanup.');
              const state = store.getState();
              const record = observeAndSave(state, row, settings);
              if (record?.lockedByUser) throw new PluginError('LOCKED', 'The conversation is locked.');
              if (expectedTitle !== undefined && expectedTitle !== row.title) {
                throw new PluginError('TITLE_CHANGED', 'The title changed since preview. Refresh it before applying.');
              }
              if (title === row.title) return;
              const savedBatch = state.backups.find(entry => entry.id === batch.id) ?? batch;
              if (!batchId) state.backups.push(savedBatch);
              savedBatch.items.push({
                conversationId: id, previousTitle: row.title, previousAnnotationTitle: row.annotationTitle,
                previousRecord: record ?? null, appliedTitle: title, status: 'pending',
              });
              const next = generatedRecord(record, row, title, 'batch', { historical: true });
              stageTitle(state, id, title, next);
              batchId = batch.id;
              return next;
            });
            if (!after) return skip('UNCHANGED', title);
            await finishTitle(row, title, after, state => {
              state.backups.find(entry => entry.id === batchId).items.find(item => item.conversationId === id).status = 'applied';
            });
            return { updated: true, title, source: 'batch' };
          });
          results.push({ conversationId: id, ...result });
        } catch (error) {
          results.push({ conversationId: id, updated: false, ...errorDetails(error) });
        }
      }
      return { batchId, results };
    });
  }

  async function rollbackBatch() {
    return store.withBatchLock(async () => {
      const batch = recentBatch(store.getState());
      if (!batch) return { batchId: null, results: [] };
      const batchFrom = state => state.backups.find(entry => entry.id === batch.id);
      const results = [];
      for (const { conversationId: id, status } of batch.items) {
        if (['restored', 'conflict'].includes(status)) continue;
        const itemFrom = state => batchFrom(state).items.find(item => item.conversationId === id);
        try {
          const result = await store.withTitleLock(id, async () => {
            const row = await adapter.getConversation(id);
            const prepared = await store.withWrite(() => {
              const state = store.getState();
              const item = itemFrom(state);
              const record = observed(state, row, store.getSettings());
              if (row.annotationTitle === item.previousAnnotationTitle && (item.status === 'pending' || item.restoring)) {
                item.status = 'restored';
                store.saveState(state);
                return { restored: true, title: row.title };
              }
              if (row.annotationTitle !== item.appliedTitle || record?.lockedByUser) {
                item.status = 'conflict';
                store.saveState(state);
                return { restored: false, code: 'TITLE_CHANGED', message: 'A later edit or lock was preserved.' };
              }
              item.restoring = true;
              stageTitle(state, id, item.previousAnnotationTitle, item.previousRecord);
              return { item };
            });
            if (!prepared.item) return prepared;
            const { previousAnnotationTitle, previousRecord } = prepared.item;
            const restored = await finishTitle(row, previousAnnotationTitle, previousRecord, state => {
              itemFrom(state).status = 'restored';
            });
            return { restored: true, title: restored.title };
          });
          results.push({ conversationId: id, ...result });
        } catch (error) {
          results.push({ conversationId: id, restored: false, ...errorDetails(error) });
        }
      }
      await store.withWrite(() => {
        const state = store.getState();
        const current = batchFrom(state);
        if (current.items.every(item => ['restored', 'conflict'].includes(item.status))) {
          current.rolledBackAt = now();
          store.saveState(state);
        }
      });
      return { batchId: batch.id, results };
    });
  }

  async function runBackground(input) {
    if (isChildConversation(input)) return skip('CHILD_CONVERSATION');
    if (isAbortedStop(input)) return skip('ABORTED_STOP');
    const { firstOnly = false } = input;
    const lastUserInput = input.lastUserInput ?? input.last_user_input;
    if (typeof lastUserInput === 'string' && isControlOnlyMessage(lastUserInput)) return skip('CONTROL_COMMAND');
    const id = activeId(input.conversationId ?? input.conversation_id ?? input.session_id);
    const result = await store.withBackgroundLock(id, firstOnly, () =>
      evaluateBackground(id, input.transcriptPath ?? input.transcript_path, lastUserInput, firstOnly, isBusyStop(input)));
    return result ?? skip('WORK_IN_PROGRESS');
  }

  async function evaluateBackground(id, transcriptPath, lastUserInput, firstOnly, busy) {
    const settings = store.getSettings();
    if (!settings.enabled || settings.mode !== 'background') return skip('WRONG_MODE');
    if (firstOnly && !settings.autoTitle) return skip('AUTO_TITLE_DISABLED');
    const tracked = recordFor(store.getState(), id);
    if (tracked?.lockedByUser) return skip('LOCKED', tracked.lastSeenTitle, true);
    const firstTitleOnly = firstOnly || busy;
    if (firstTitleOnly && !tracked?.pending && (!isFirstTitle(tracked) || (firstOnly && tracked?.historical))) {
      return skip('FIRST_TITLE_ONLY');
    }
    const transcript = transcriptPath ?? adapter.transcriptFor(id);
    const expected = normalizeMessageWhitespace(extractHumanMessageText(lastUserInput));
    const hasExpectedInput = typeof lastUserInput === 'string';
    const latestMessage = transcript => normalizeMessageWhitespace(extractHumanMessageText(transcript.messages.at(-1)));
    const caughtUp = messages => !hasExpectedInput
      ? messages.turns || messages.lastInputWasControl
      : messages.turns && !messages.lastInputWasControl && latestMessage(messages) === expected;
    const signal = AbortSignal.timeout(1950);
    let messages = { messages: [], turns: 0 };
    try {
      messages = await readUserMessages(transcript, { keepOriginal: true, signal });
      for (const wait of [250, 500, 1000]) {
        if (caughtUp(messages)) break;
        await delay(wait, undefined, { signal });
        messages = await readUserMessages(transcript, { keepOriginal: true, signal });
      }
    } catch (error) {
      if (!signal.aborted || (error.name !== 'AbortError' && error !== signal.reason)) throw error;
    }
    if (messages.lastInputWasControl) return skip('CONTROL_COMMAND');
    if (!messages.turns) return skip('TRANSCRIPT_UNAVAILABLE');
    let observation;
    try {
      observation = await readObserved(id);
    } catch (error) {
      const rows = await adapter.localConversations(100, { includeArchived: true }).catch(() => []);
      const local = rows.find(row => row.conversationId === id);
      if (isChildConversation(local)) return skip('CHILD_CONVERSATION');
      // A failed live lookup cannot establish that an untracked session is top-level.
      if ((local || tracked?.historical === false) && settings.autoTitle
        && isFirstTitle(tracked, isFormattedPluginTitle(local?.title))
        && isActiveSession({ ...messages, record: tracked })) {
        await markAutoTitlePending(id, errorDetails(error).code);
      }
      throw error;
    }
    const { conversation, record } = observation;
    if (isChildConversation(conversation)) return skip('CHILD_CONVERSATION', conversation.title);
    const activeSession = isActiveSession({ ...messages, record });
    const formatted = isFormattedPluginTitle(conversation.title);
    const first = isFirstTitle(record, formatted);
    if (firstTitleOnly && (!first || (firstOnly && !activeSession))) return skip('FIRST_TITLE_ONLY', conversation.title);
    const reason = automaticPolicy({ settings, record, formatted, turns: messages.turns, mode: 'background', activeSession });
    if (reason) return skip(reason, conversation.title, record?.lockedByUser);
    if (alreadyEvaluated(record, conversation, messages.turns)) return skip('ALREADY_EVALUATED', conversation.title);

    const needsFirstTitle = first && settings.autoTitle && activeSession;
    if (!caughtUp(messages)) {
      if (needsFirstTitle) await markAutoTitlePending(id, 'STALE_TRANSCRIPT');
      return skip('STALE_TRANSCRIPT');
    }
    const result = await suggestTitle({
      store, settings, ...messages, useModel: true, currentTitle: formatted ? conversation.title : undefined,
    }).catch(async error => {
      try {
        if (needsFirstTitle) await markAutoTitlePending(id, errorDetails(error).code);
      } finally {
        throw error;
      }
    });
    const latest = await readUserMessages(transcript, { keepOriginal: true });
    if (latest.lastInputWasControl || latest.turns !== messages.turns || latestMessage(latest) !== latestMessage(messages)) {
      if (needsFirstTitle) await markAutoTitlePending(id, 'STALE_TRANSCRIPT');
      return skip('STALE_TRANSCRIPT');
    }
    if (needsFirstTitle && (result.providerError || !result.title)) {
      await markAutoTitlePending(id, result.providerError ?? 'EMPTY_TITLE');
    }
    if (!result.title || result.title === conversation.title) {
      if (!result.providerError && formatted) {
        await store.withWrite(() => {
          const state = store.getState();
          const current = recordFor(state, id);
          if (current?.updatedAt === record?.updatedAt && !current?.pending && !current?.lockedByUser) {
            state.conversations[id] = { ...current, historical: current?.historical ?? !activeSession,
              lastSeenTitle: conversation.title, lastEvaluatedTitle: conversation.title,
              lastEvaluatedTurn: messages.turns, updatedAt: now() };
            store.saveState(state);
          }
        });
      }
      return { ...skip('UNCHANGED', conversation.title), source: result.source, providerError: result.providerError };
    }
    const parts = parseTypeAndTheme(result.title);
    const userMessage = formatted ? messages.messages.join('\n') || conversation.title : messages.messages[0];
    const changed = await setSessionTitle({ conversationId: id, ...parts, userMessage },
      { mode: 'background', expectedConversation: conversation, messages, source: result.source, activeSession, firstTitleOnly }).catch(async error => {
      try {
        if (needsFirstTitle) await markAutoTitlePending(id, errorDetails(error).code);
      } finally {
        throw error;
      }
    });
    return { ...changed, providerError: result.providerError };
  }

  return { getTitleStatus, setSessionTitle, restorePreviousTitle, toggleLock, dashboard,
    refreshModels: async () => ({ providerCatalog: await discoverProviderCatalog({ env, probeAgyModels: true }) }),
    testProvider, fetchApiModels, previewHistory, applyRetitles, rollbackBatch, runBackground };
}
