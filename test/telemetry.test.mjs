import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { contextWindowForModel, createTelemetryService, estimateStepCostUsd, parseQuotaOutput, parseTranscriptMetrics, pricingForModel } from '../src/core/telemetry.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-23T14:37:00.000Z');
const iso = ms => new Date(ms).toISOString();
const noQuota = { status: 'unavailable', fetchedAt: null, groups: [] };
const quotaJson = groups => JSON.stringify({ command: { data: { groups } } });

function planner(step, ms, fields = {}) {
  return {
    type: 'PLANNER_RESPONSE', status: 'OK', step_index: step, created_at: iso(ms), model: 'gemini-4-neon-high',
    input_tokens: 100, cache_read_tokens: 300, output_tokens: 20, tool_calls: ['read'], ...fields,
  };
}

function error(ms, fields = {}) {
  return { type: 'ERROR_MESSAGE', created_at: iso(ms), ...fields };
}

async function fixture(t) {
  const localRoot = await mkdtemp(join(tmpdir(), 'agy-telemetry-'));
  t.after(() => rm(localRoot, { recursive: true, force: true }));
  const bin = join(localRoot, 'bin');
  await mkdir(bin);
  const executable = join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy');
  await writeFile(executable, 'fixture');
  await chmod(executable, 0o700);
  const env = { PATH: bin };

  return {
    localRoot, executable, env,
    service(overrides = {}) {
      return createTelemetryService({
        store: { getSettings: () => ({ monitorEnabled: true }) },
        adapter: { localConversations: async () => [] },
        env, localRoot, now: () => NOW,
        execQuota: async () => ({ stdout: quotaJson([]) }), ...overrides,
      });
    },
    async transcript(id, rows, modified = NOW) {
      const dir = join(localRoot, 'brain', id, '.system_generated', 'logs');
      const path = join(dir, 'transcript.jsonl');
      await mkdir(dir, { recursive: true });
      await writeFile(path, rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n'));
      await utimes(path, modified / 1000, modified / 1000);
      return path;
    },
  };
}

test('context windows cover all documented model families and the fallback', () => {
  for (const id of ['gemini-4-neon-high', 'gemini-4-helium-high', 'gemini-4-carbon', 'gemini-3-pro', 'gemini-2.5-flash']) {
    assert.equal(contextWindowForModel(id), 1_000_000, id);
  }
  for (const id of ['gpt-6.3', ' GPT-5.4 ', 'o3-mini', 'o4-mini']) {
    assert.equal(contextWindowForModel(id), 400_000, id);
  }
  for (const id of ['gpt-4.1', 'deepseek-chat', 'kimi-k2', 'glm-4', 'qwen-plus']) {
    assert.equal(contextWindowForModel(id), 128_000, id);
  }
  for (const id of ['claude-opus-5-5', 'custom', '', undefined]) assert.equal(contextWindowForModel(id), 200_000, id);
});

test('quota parsing validates the envelope, clamps fractions, and calculates pacing', () => {
  for (const bad of ['broken {', 'null', '{}', '{"command":{"data":{"groups":{}}}}']) {
    assert.deepEqual(parseQuotaOutput(bad, NOW), noQuota);
  }
  const bucket = (id, window, remaining_fraction, reset) => ({
    id, name: `Bucket ${id}`, window, remaining_fraction, reset_time: reset,
  });
  const { status, fetchedAt, groups } = parseQuotaOutput(quotaJson([{
    name: 'Plan', description: 'Quota group', buckets: [
      bucket('ahead', 'weekly', 0.58, iso(NOW + 3.5 * DAY)),
      bucket('fast', '5h', 0.4, iso(NOW + 2.5 * HOUR)),
      bucket('pace', '5h', 0.52, iso(NOW + 2.5 * HOUR)),
      bucket('full', '5h', 1.2),
      bucket('empty', 'weekly', -1, iso(NOW)),
      bucket('past', 'weekly', 0.7, iso(NOW - HOUR)),
      bucket('too-late', '5h', 0.9, iso(NOW + 6 * HOUR)),
      bucket('unknown-window', 'daily', 0.5, iso(NOW + HOUR)),
      bucket('unknown-reset', '5h', 0.5, 'tomorrow'),
      bucket('invalid-fraction', '5h', null),
    ],
  }]), NOW);
  assert.equal(status, 'ok');
  assert.equal(fetchedAt, iso(NOW));
  assert.equal(groups[0].name, 'Plan');
  assert.equal(groups[0].description, 'Quota group');
  const [ahead, fast, pace, full, empty, past, tooLate, unknownWindow, unknownReset] = groups[0].buckets;
  assert.equal(groups[0].buckets.length, 9);
  assert.deepEqual(ahead, {
    id: 'ahead', name: 'Bucket ahead', window: 'weekly', remainingFraction: 0.58, usedFraction: 1 - 0.58,
    resetTime: iso(NOW + 3.5 * DAY), resetInMs: 3.5 * DAY, expectedRemaining: 0.5,
    paceDelta: 0.58 - 0.5, paceTone: 'ahead',
  });
  assert.equal(fast.paceTone, 'fast_burn');
  assert.equal(pace.paceTone, 'on_pace');
  assert.deepEqual(full, {
    id: 'full', name: 'Bucket full', window: '5h', remainingFraction: 1, usedFraction: 0,
    resetTime: null, resetInMs: null, expectedRemaining: null, paceDelta: null, paceTone: 'ahead',
  });
  assert.equal(empty.remainingFraction, 0);
  assert.equal(empty.usedFraction, 1);
  assert.equal(empty.expectedRemaining, 0);
  assert.equal(empty.paceTone, 'on_pace');
  assert.equal(past.resetInMs, -HOUR);
  assert.equal(unknownWindow.resetInMs, HOUR);
  assert.equal(unknownReset.resetTime, null);
  for (const item of [past, tooLate, unknownWindow, unknownReset]) {
    assert.equal(item.expectedRemaining, null);
    assert.equal(item.paceDelta, null);
    assert.equal(item.paceTone, 'unknown');
  }
});

test('transcript parsing tolerates malformed lines and counts each error row once', () => {
  const metrics = parseTranscriptMetrics([
    '{broken', '', 'null', '[]', JSON.stringify({ type: 'USER_INPUT', tool_calls: ['ignore'] }),
    JSON.stringify(planner(4, NOW, { input_tokens: '100', tool_calls: ['read', 'write'] })),
    JSON.stringify(planner(5, NOW, { status: 'ERROR', input_tokens: '-10', cache_read_tokens: 'Infinity', output_tokens: 'bad', tool_calls: 'bad' })),
    JSON.stringify(error(NOW, { status: 'ERROR' })), JSON.stringify(error(NOW - HOUR, { error_code: 'E' })),
    JSON.stringify({ type: 'OTHER', status: 'ERROR' }),
  ].join('\r\n'));
  assert.deepEqual(metrics.steps[0], {
    step: 4, ts: iso(NOW), contextTokens: 400, freshInputTokens: 100, cacheReadTokens: 300, outputTokens: 20,
    cacheHitRate: 0.75, model: 'gemini-4-neon-high', toolCalls: 2, durationSec: null, tps: null,
  });
  assert.equal(metrics.steps.length, 2);
  assert.equal(metrics.steps[1].contextTokens, 0);
  assert.equal(metrics.steps[1].outputTokens, 0);
  assert.equal(metrics.steps[1].cacheHitRate, 0);
  assert.equal(metrics.steps[1].toolCalls, 0);
  assert.equal(metrics.errorCount, 4);
  assert.deepEqual(metrics.errorTimes.slice(0, 3), [NOW, NOW, NOW - HOUR]);
  assert.ok(Number.isNaN(metrics.errorTimes[3]));
});

test('disabled telemetry short-circuits even on explicit refresh and invalid IDs', async t => {
  const f = await fixture(t);
  let reads = 0;
  const service = f.service({
    store: { getSettings: () => ({ monitorEnabled: false }) },
    localRoot: Symbol('must not scan'),
    adapter: { localConversations: async () => { reads++; } },
    execQuota: async () => { reads++; },
  });
  assert.deepEqual(await service.getTelemetry({ window: '30d', refreshQuota: true, conversationId: '../ignored' }), {
    enabled: false, generatedAt: iso(NOW), window: '30d',
  });
  assert.equal(reads, 0);
});

test('quota execution uses provider resolution, a 45-second TTL and forced refresh', async t => {
  const f = await fixture(t);
  let clock = NOW;
  const calls = [];
  const service = f.service({ now: () => clock, execQuota: async (...args) => {
    calls.push(args);
    return { stdout: quotaJson([]) };
  } });
  const first = await service.getTelemetry();
  const [[command, args, options]] = calls;
  assert.equal(command, f.executable);
  assert.deepEqual(args, ['usage', '--json']);
  assert.equal(options.timeout, 12_000);
  assert.equal(options.maxBuffer, 256 * 1024);
  assert.equal(options.windowsHide, true);
  assert.ok(options.env.PATH.startsWith(f.env.PATH));
  assert.deepEqual(first.quota, { status: 'ok', fetchedAt: iso(NOW), groups: [] });
  clock = NOW + 44_999;
  assert.deepEqual((await service.getTelemetry()).quota, first.quota);
  assert.equal(calls.length, 1);
  clock++;
  assert.equal((await service.getTelemetry()).quota.fetchedAt, iso(clock));
  assert.equal(calls.length, 2);
  clock++;
  assert.equal((await service.getTelemetry({ refreshQuota: true })).quota.fetchedAt, iso(clock));
  assert.equal(calls.length, 3);
});

test('quota failures leave local telemetry usable and can be retried on refresh', async t => {
  const f = await fixture(t);
  await f.transcript('local', [planner(1, NOW)]);
  const results = [Object.assign(new Error('launch'), { code: 'ENOENT' }),
    Object.assign(new Error('exit'), { code: 1 }), Object.assign(new Error('timeout'), { killed: true }),
    { stdout: '{invalid json' }, { stdout: quotaJson([]) }];
  const service = f.service({ execQuota: async () => {
    const result = results.shift();
    if (result instanceof Error) throw result;
    return result;
  } });
  for (let index = 0; index < 4; index++) {
    const result = await service.getTelemetry({ refreshQuota: true });
    assert.deepEqual(result.quota, noQuota);
    assert.equal(result.summary.totalRequests, 1);
    assert.equal(result.activeSession.conversationId, 'local');
  }
  assert.equal((await service.getTelemetry({ refreshQuota: true })).quota.status, 'ok');
});

test('missing brain directory and failed title lookup produce empty telemetry for all windows', async t => {
  const f = await fixture(t);
  const service = f.service({ adapter: { localConversations: async () => { throw Error('unavailable'); } } });
  for (const [window, count] of [['24h', 24], ['7d', 7], ['30d', 30]]) {
    const data = await service.getTelemetry({ window });
    assert.equal(data.window, window);
    assert.equal(data.generatedAt, iso(NOW));
    assert.equal(data.enabled, true);
    assert.deepEqual(data.summary, {
      totalRequests: 0, totalSessions: 0, totalTokens: 0, freshInputTokens: 0, cacheReadTokens: 0,
      outputTokens: 0, estimatedCostUsd: 0, freshInputCostUsd: 0, cacheReadCostUsd: 0, outputCostUsd: 0, cacheSavedUsd: 0,
      cacheHitRate: 0, toolCalls: 0, errorCount: 0, errorRate: 0,
      avgTps: null, peakTps: null, tpsSamples: 0, skippedSessions: 0,
    });
    assert.equal(data.activeSession, null);
    assert.deepEqual(data.topSessions, []);
    assert.deepEqual(data.models, []);
    assert.equal(data.activity.length, count);
    assert.equal(new Set(data.activity.map(item => item.key)).size, count);
    assert.ok(data.activity.every(item => item.requests === 0 && item.totalTokens === 0));
  }
});

test('window totals, activity, models and top sessions use only in-window steps', async t => {
  const f = await fixture(t);
  await f.transcript('neon', [planner(1, NOW - 8 * DAY, { input_tokens: 999_999 }),
    planner(2, NOW - 7 * DAY), planner(3, NOW), error(NOW - 9 * DAY), error(NOW)]);
  await f.transcript('claude', [planner(1, NOW - DAY, {
    model: 'claude-opus-5-5', input_tokens: 600, cache_read_tokens: 0, output_tokens: 50, tool_calls: [],
  }), error(NOW + DAY)], NOW - HOUR);
  await f.transcript('helium', [planner(1, NOW - DAY, {
    model: 'gemini-4-helium-high', input_tokens: 70, cache_read_tokens: 30, output_tokens: 10,
  })], NOW - DAY);
  const service = f.service({ adapter: { async localConversations(limit, options) {
    assert.equal(limit, 160);
    assert.deepEqual(options, { includeArchived: true });
    return [{ conversationId: 'neon', title: 'Saved title' }];
  } } });
  const data = await service.getTelemetry();
  assert.equal(data.window, '7d');
  assert.deepEqual(data.summary, {
    totalRequests: 4, totalSessions: 3, totalTokens: 1600, freshInputTokens: 870, cacheReadTokens: 630,
    outputTokens: 100, estimatedCostUsd: 0.005316, freshInputCostUsd: 0.003435, cacheReadCostUsd: 0.000121,
    outputCostUsd: 0.00176, cacheSavedUsd: 0.001094, cacheHitRate: 630 / 1500, toolCalls: 3, errorCount: 1, errorRate: 1 / 4,
    avgTps: null, peakTps: null, tpsSamples: 0, skippedSessions: 0,
  });
  assert.deepEqual(data.models.map(item => [item.displayName, item.totalTokens, item.share]), [
    ['Gemini 4 Neon (High)', 840, 840 / 1600], ['Claude Opus 5.5', 650, 650 / 1600],
    ['Gemini 4 Helium (High)', 110, 110 / 1600],
  ]);
  assert.deepEqual(data.topSessions.map(item => [item.conversationId, item.title, item.peakContextTokens]), [
    ['claude', 'claude', 600], ['neon', 'Saved title', 400], ['helium', 'helium', 100],
  ]);
  assert.deepEqual(data.topSessions[1], {
    conversationId: 'neon', title: 'Saved title', model: 'gemini-4-neon-high', updatedAt: iso(NOW),
    peakContextTokens: 400, currentContextTokens: 400, contextWindowTokens: 1_000_000, contextPercent: 0.04,
    health: 'fresh', requests: 2, totalTokens: 840, estimatedCostUsd: 0.001, cacheHitRate: 0.75, avgTps: null, latestTps: null,
  });
  assert.deepEqual(data.activity[0], {
    key: '2026-12-17', label: '12/17', startMs: NOW - 7 * DAY, endMs: NOW - 6 * DAY,
    requests: 1, totalTokens: 420, freshInputTokens: 100, cacheReadTokens: 300, outputTokens: 20, estimatedCostUsd: 0.0005,
  });
  assert.equal(data.activity.reduce((sum, bucket) => sum + bucket.totalTokens, 0), data.summary.totalTokens);
  const active = data.activeSession;
  assert.equal(active.title, 'Saved title');
  assert.equal(active.sessionTotalTokens, 1_001_159);
  assert.equal(active.sessionCacheHitRate, 900 / 1_001_099);
  assert.equal(active.latestCacheHitRate, 0.75);
  assert.equal(active.requests, 3);
  assert.equal(active.toolCalls, 3);
  assert.equal(active.errorCount, 2);
  assert.deepEqual(active.timeline.map(point => point.step), [1, 2, 3]);
});

test('active selection prefers an explicit ID, then the environment, then newest model data', async t => {
  const f = await fixture(t);
  await f.transcript('older', [planner(1, NOW - 12 * DAY)], NOW - 12 * DAY);
  await f.transcript('newest', [planner(1, NOW - HOUR)], NOW - HOUR);
  await f.transcript('errors-only', [error(NOW, { error_code: 'overloaded' })]);
  const env = { ...f.env, ANTIGRAVITY_CONVERSATION_ID: 'older' };
  const service = f.service({ env, adapter: { localConversations() { throw Error('no titles'); } } });
  const data = await service.getTelemetry({ window: '24h' });
  assert.equal(data.activeSession.conversationId, 'older');
  assert.equal(data.activeSession.title, 'older');
  assert.equal(data.summary.totalRequests, 1);
  assert.equal(data.summary.errorCount, 1);
  assert.equal(data.summary.errorRate, 1);
  assert.equal(data.activity.length, 24);
  assert.equal(data.activity.at(-1).key, '2026-12-23T14:00:00.000Z');
  assert.equal(data.activity.at(-1).label, '14:00');
  assert.equal((await service.getTelemetry({ conversationId: 'newest' })).activeSession.conversationId, 'newest');
  assert.equal((await service.getTelemetry({ conversationId: 'missing' })).activeSession, null);
  env.ANTIGRAVITY_CONVERSATION_ID = 'errors-only';
  assert.equal((await service.getTelemetry()).activeSession.conversationId, 'newest');
  env.ANTIGRAVITY_CONVERSATION_ID = '../invalid';
  assert.equal((await service.getTelemetry()).activeSession.conversationId, 'newest');
  await assert.rejects(service.getTelemetry({ conversationId: '../invalid' }), { code: 'CONVERSATION_ID_REQUIRED' });
  await assert.rejects(service.getTelemetry({ window: 'toString' }), RangeError);
});

test('context health thresholds and timeline sampling retain accurate endpoint metrics', async t => {
  const f = await fixture(t);
  const sessions = [['fresh', 69_999, 'fresh'], ['warm', 70_000, 'warm'], ['heavy', 130_000, 'heavy'],
    ['critical', 164_000, 'critical'], ['saturated', 225_000, 'critical']];
  await Promise.all(sessions.map(([id, input]) => f.transcript(id, [planner(1, NOW, {
    model: 'claude-opus-5-5', input_tokens: input, cache_read_tokens: 0,
  })])));
  await f.transcript('long', Array.from({ length: 100 }, (_, index) => planner(index, NOW - (99 - index) * HOUR, {
    input_tokens: index, cache_read_tokens: 100, output_tokens: 1,
  })));
  const data = await f.service().getTelemetry({ conversationId: 'long' });
  for (const [id, input, health] of sessions) {
    const session = data.topSessions.find(item => item.conversationId === id);
    assert.equal(session.health, health);
    assert.equal(session.contextPercent, Math.min(100, input / 2000));
  }
  const active = data.activeSession;
  assert.equal(active.requests, 100);
  assert.equal(active.timeline.length, 36);
  assert.equal(active.timeline[0].step, 0);
  assert.ok(active.timeline.slice(1).every((point, index) => [2, 3].includes(point.step - active.timeline[index].step)));
  assert.deepEqual(active.timeline.at(-1), {
    step: 99, ts: iso(NOW), contextTokens: 199, freshInputTokens: 99, cacheReadTokens: 100,
    outputTokens: 1, cacheHitRate: 100 / 199, model: 'gemini-4-neon-high', durationSec: null, tps: null,
  });
  assert.equal(active.currentContextTokens, 199);
  assert.equal(active.sessionTotalTokens, 15_050);
});

test('scan skips missing, stale and oversized transcripts and caps ranked lists', async t => {
  const f = await fixture(t);
  const large = await f.transcript('oversized', [planner(1, NOW)]);
  await truncate(large, 15 * 1024 * 1024 + 1);
  await mkdir(join(f.localRoot, 'brain', 'no-transcript'));
  await f.transcript('stale', [planner(1, NOW)], NOW - 40 * DAY);
  await Promise.all(Array.from({ length: 82 }, (_, index) => f.transcript(`session-${index}`, [planner(1, NOW, {
    model: `custom-${index}`, input_tokens: index,
  })], NOW - (82 - index) * 1000)));
  const service = f.service();
  const data = await service.getTelemetry({ window: '30d' });
  assert.equal(data.summary.totalRequests, 80);
  assert.equal(data.summary.totalSessions, 80);
  assert.equal(data.activeSession.conversationId, 'session-81');
  assert.deepEqual(data.topSessions.map(item => item.conversationId),
    Array.from({ length: 8 }, (_, index) => `session-${81 - index}`));
  assert.deepEqual(data.models.map(item => item.displayName),
    Array.from({ length: 8 }, (_, index) => `Custom ${81 - index}`));
  const requested = await service.getTelemetry({ window: '30d', conversationId: 'session-0' });
  assert.equal(requested.activeSession.conversationId, 'session-0');
  assert.equal(requested.summary.totalRequests, 80);
  // Inspecting an older session must NOT distort the global top-80 window totals
  assert.equal(requested.summary.totalTokens, data.summary.totalTokens);
  assert.equal(requested.summary.skippedSessions, 3);
  assert.equal((await service.getTelemetry({ conversationId: 'oversized' })).activeSession, null);
});

test('TPS calculation uses automated continuation steps, ignores human think time, and filters outliers', async t => {
  const f = await fixture(t);
  await f.transcript('speed-session', [
    planner(1, NOW - 60_000, { output_tokens: 400 }),
    { step_index: 2, type: 'GENERIC', status: 'DONE', created_at: iso(NOW - 55_000) }, // 5s -> 80.0 tok/s
    planner(3, NOW - 50_000, { output_tokens: 600 }),
    { step_index: 4, type: 'GENERIC', status: 'DONE', created_at: iso(NOW - 40_000) }, // 10s -> 60.0 tok/s
    planner(5, NOW - 35_000, { output_tokens: 200 }),
    { step_index: 6, type: 'USER_INPUT', status: 'DONE', created_at: iso(NOW - 10_000) }, // human wait -> ignored
    planner(7, NOW - 8_000, { output_tokens: 900 }),
    { step_index: 8, type: 'GENERIC', status: 'DONE', created_at: iso(NOW - 7_500) }, // 0.5s -> 1800 tok/s outlier -> ignored
  ]);
  const data = await f.service().getTelemetry({ conversationId: 'speed-session' });
  assert.equal(data.activeSession.tpsSamples, 2);
  assert.equal(data.activeSession.latestTps, 60);
  assert.equal(data.activeSession.peakTps, 80);
  assert.equal(data.activeSession.avgTps, 66.7);
  assert.equal(data.summary.avgTps, 66.7);
  assert.equal(data.models[0].avgTps, 66.7);
});

test('quota cache recomputes remaining time dynamically and expires across reset boundary', async t => {
  const f = await fixture(t);
  let clock = NOW;
  let calls = 0;
  const service = f.service({
    now: () => clock,
    execQuota: async () => {
      calls++;
      return { stdout: quotaJson([{ name: 'Claude and GPT models', buckets: [{ id: 'b', window: '5h', remaining_fraction: 0.5, reset_time: iso(NOW + 20_000) }] }]) };
    },
  });
  const first = await service.getTelemetry();
  assert.equal(first.quota.groups[0].name, 'Claude & GPT Models');
  assert.equal(first.quota.groups[0].buckets[0].resetInMs, 20_000);
  clock = NOW + 10_000;
  const second = await service.getTelemetry();
  assert.equal(calls, 1);
  assert.equal(second.quota.groups[0].buckets[0].resetInMs, 10_000);
  clock = NOW + 21_000; // past reset_time -> auto-invalidate cache
  await service.getTelemetry();
  assert.equal(calls, 2);
});

test('reference API pricing estimates USD costs and cache savings per model family', () => {
  assert.deepEqual(pricingForModel('gemini-4-neon-high'), { input: 2.0, cacheRead: 0.2, output: 12.0 });
  assert.deepEqual(pricingForModel('gemini-4-helium-high'), { input: 0.5, cacheRead: 0.05, output: 3.0 });
  assert.deepEqual(pricingForModel('claude-opus-4-6'), { input: 5.0, cacheRead: 0.5, output: 25.0 });
  assert.deepEqual(pricingForModel('gpt-6.3-astra'), { input: 2.5, cacheRead: 0.25, output: 10.0 });
  assert.deepEqual(pricingForModel('deepseek-v4.1-flash'), { input: 0.28, cacheRead: 0.028, output: 0.42 });
  const cost = estimateStepCostUsd({
    model: 'gemini-4-neon-high', freshInputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 500_000,
  });
  assert.equal(Number(cost.freshUsd.toFixed(4)), 2.0);
  assert.equal(Number(cost.cacheUsd.toFixed(4)), 0.2);
  assert.equal(Number(cost.outputUsd.toFixed(4)), 6.0);
  assert.equal(Number(cost.totalUsd.toFixed(4)), 8.2);
  assert.equal(Number(cost.cacheSavedUsd.toFixed(4)), 1.8);
});
