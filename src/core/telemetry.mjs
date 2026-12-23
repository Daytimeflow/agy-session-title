import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { withPath } from '../../bin/node-runtime.mjs';
import { localDataRoot } from './agy-adapter.mjs';
import { findProviderExecutable, providerInvocation, providerSearchDirs } from './provider.mjs';
import { assertConversationId } from './store.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WINDOWS = { '24h': [24, HOUR], '7d': [7, DAY], '30d': [30, DAY] };
const QUOTA_WINDOWS = { weekly: 7 * DAY, '5h': 5 * HOUR };
const QUOTA_TTL = 45_000;
const MAX_TRANSCRIPT_BYTES = 15 * 1024 * 1024;
const MAX_TRANSCRIPTS = 80;
const MAX_TIMELINE_POINTS = 36;
const MAX_PARSED_CACHE = 160;
const MIN_TPS_OUTPUT = 15;
const MIN_TPS_SEC = 0.5;
const MAX_TPS_SEC = 180;
const MAX_TPS_VALUE = 600;
const AUTO_NEXT_TYPES = new Set(['GENERIC', 'SYSTEM_MESSAGE', 'PLANNER_RESPONSE']);
const run = promisify(execFile);

const clampFraction = value => Math.max(0, Math.min(1, value));
const timestamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const iso = ms => new Date(ms).toISOString();
const string = value => typeof value === 'string' ? value : '';
const cacheHitRate = ({ freshInputTokens, cacheReadTokens }) =>
  cacheReadTokens / (freshInputTokens + cacheReadTokens) || 0;

export function contextWindowForModel(model) {
  const id = string(model).trim().toLowerCase();
  if (id.startsWith('gemini-')) return 1_000_000;
  if (/^(?:gpt-[56]|o[34])/.test(id)) return 400_000;
  if (/^(?:gpt-4|(?:deepseek|kimi|glm|qwen)-)/.test(id)) return 128_000;
  return 200_000;
}

/**
 * Reference public API pricing in USD per 1M tokens (inspired by cc-switch).
 * Used purely for local equivalent-cost visualization (USD / CNY).
 */
export function pricingForModel(model) {
  const id = string(model).trim().toLowerCase();
  if (id.startsWith('gemini-')) {
    if (/(?:flash|helium|hydrogen|carbon|lite)/.test(id)) return { input: 0.5, cacheRead: 0.05, output: 3.0 };
    return { input: 2.0, cacheRead: 0.2, output: 12.0 };
  }
  if (id.startsWith('claude-')) {
    if (id.includes('opus')) return { input: 5.0, cacheRead: 0.5, output: 25.0 };
    if (id.includes('haiku')) return { input: 1.0, cacheRead: 0.1, output: 5.0 };
    return { input: 3.0, cacheRead: 0.3, output: 15.0 };
  }
  if (/^(?:gpt-[56]|o[34])/.test(id)) {
    if (/(?:mini|nano|luna)/.test(id)) return { input: 0.4, cacheRead: 0.04, output: 1.6 };
    return { input: 2.5, cacheRead: 0.25, output: 10.0 };
  }
  if (id.startsWith('gpt-4')) {
    if (id.includes('mini')) return { input: 0.15, cacheRead: 0.075, output: 0.6 };
    return { input: 2.0, cacheRead: 0.5, output: 8.0 };
  }
  if (id.startsWith('deepseek')) return { input: 0.28, cacheRead: 0.028, output: 0.42 };
  if (/^(?:kimi|glm|qwen)/.test(id)) return { input: 0.6, cacheRead: 0.15, output: 2.4 };
  return { input: 1.5, cacheRead: 0.15, output: 6.0 };
}

const roundUsd = value => Number(value.toFixed(6));

export function estimateStepCostUsd(step) {
  const rate = pricingForModel(step.model);
  const freshCost = (step.freshInputTokens / 1_000_000) * rate.input;
  const cacheCost = (step.cacheReadTokens / 1_000_000) * rate.cacheRead;
  const outputCost = (step.outputTokens / 1_000_000) * rate.output;
  const cacheSaved = (step.cacheReadTokens / 1_000_000) * Math.max(0, rate.input - rate.cacheRead);
  return {
    totalUsd: freshCost + cacheCost + outputCost,
    freshUsd: freshCost,
    cacheUsd: cacheCost,
    outputUsd: outputCost,
    cacheSavedUsd: cacheSaved,
  };
}

function displayNameForModel(model) {
  const titleCase = word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  const words = model.replace(/^(claude-[a-z]+-\d+)-(\d+)(?=[:-]|$)/i, '$1.$2')
    .split(/[-_/\s:]+/).filter(Boolean);
  const effort = /^(?:low|medium|high|xhigh|max)$/i.test(words.at(-1)) ? words.pop() : '';
  const name = words.map(word => {
    if (/^(?:gpt|glm)$/i.test(word)) return word.toUpperCase();
    if (/^deepseek$/i.test(word)) return 'DeepSeek';
    return titleCase(word);
  }).join(' ');
  return effort ? `${name} (${titleCase(effort)})`.trim() : name;
}

function normalizeQuotaGroupName(name) {
  const clean = string(name).trim();
  if (/^claude and gpt models$/i.test(clean)) return 'Claude & GPT Models';
  return clean;
}

const unavailableQuota = () => ({ status: 'unavailable', fetchedAt: null, groups: [] });

function hydrateQuotaSnapshot(snapshot, nowMs) {
  if (!snapshot || snapshot.status !== 'ok') return unavailableQuota();
  return {
    status: 'ok',
    fetchedAt: snapshot.fetchedAt,
    groups: snapshot.groups.map(group => ({
      name: group.name,
      description: group.description,
      buckets: group.buckets.map(bucket => {
        const windowMs = Object.hasOwn(QUOTA_WINDOWS, bucket.window) ? QUOTA_WINDOWS[bucket.window] : 0;
        const resetMs = bucket.resetTime ? timestamp(bucket.resetTime) : NaN;
        const resetInMs = Number.isFinite(resetMs) ? resetMs - nowMs : null;
        const expectedRemaining = windowMs && resetInMs !== null && resetInMs >= 0 && resetInMs <= windowMs
          ? resetInMs / windowMs : null;
        const paceDelta = expectedRemaining === null ? null : bucket.remainingFraction - expectedRemaining;
        let paceTone = 'unknown';
        if (bucket.remainingFraction >= 0.99 || (paceDelta !== null && paceDelta >= 0.08 - Number.EPSILON)) paceTone = 'ahead';
        else if (paceDelta !== null) paceTone = paceDelta <= -0.10 + Number.EPSILON ? 'fast_burn' : 'on_pace';
        return {
          ...bucket, resetInMs, expectedRemaining, paceDelta, paceTone,
        };
      }),
    })),
  };
}

function quotaSnapshotExpired(snapshot, nowMs) {
  if (!snapshot || snapshot.status !== 'ok') return true;
  for (const group of snapshot.groups) {
    for (const bucket of group.buckets) {
      if (bucket.resetTime) {
        const resetMs = timestamp(bucket.resetTime);
        if (Number.isFinite(resetMs) && resetMs <= nowMs) return true;
      }
    }
  }
  return false;
}

export function parseQuotaOutput(stdout, nowMs) {
  let groups;
  try { groups = JSON.parse(stdout)?.command?.data?.groups; } catch { return unavailableQuota(); }
  if (!Array.isArray(groups)) return unavailableQuota();

  const snapshot = {
    status: 'ok',
    fetchedAt: iso(nowMs),
    groups: groups.filter(group => Array.isArray(group?.buckets)).map(group => ({
      name: normalizeQuotaGroupName(group.name),
      description: string(group.description),
      buckets: group.buckets.filter(bucket => Number.isFinite(bucket?.remaining_fraction)).map(bucket => {
        const window = string(bucket.window);
        const remainingFraction = clampFraction(bucket.remaining_fraction);
        const resetMs = timestamp(bucket.reset_time);
        const resetTime = Number.isFinite(resetMs) ? bucket.reset_time : null;
        return {
          id: string(bucket.id),
          name: string(bucket.name),
          window,
          remainingFraction,
          usedFraction: 1 - remainingFraction,
          resetTime,
        };
      }),
    })),
  };
  return hydrateQuotaSnapshot(snapshot, nowMs);
}

function nonnegativeNumber(value) {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export function parseTranscriptMetrics(jsonlText) {
  const steps = [];
  const errorTimes = [];
  let pendingPlanner = null;

  for (const line of jsonlText.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || typeof row !== 'object') continue;

    const ms = timestamp(row.created_at);
    const type = string(row.type);

    // Pair previous PLANNER_RESPONSE with immediate automated continuation for real TPS
    if (pendingPlanner) {
      if (AUTO_NEXT_TYPES.has(type) && Number.isFinite(ms) && Number.isFinite(pendingPlanner.ms)) {
        const durationSec = (ms - pendingPlanner.ms) / 1000;
        if (durationSec >= MIN_TPS_SEC && durationSec <= MAX_TPS_SEC && pendingPlanner.step.outputTokens >= MIN_TPS_OUTPUT) {
          const tps = pendingPlanner.step.outputTokens / durationSec;
          if (tps > 0.1 && tps <= MAX_TPS_VALUE) {
            pendingPlanner.step.durationSec = Number(durationSec.toFixed(2));
            pendingPlanner.step.tps = Number(tps.toFixed(1));
          }
        }
      }
      pendingPlanner = null;
    }

    const isPlanner = type === 'PLANNER_RESPONSE';
    const isError = type === 'ERROR_MESSAGE' || row.status === 'ERROR';
    if (isError) errorTimes.push(ms);
    if (!isPlanner) continue;

    const freshInputTokens = nonnegativeNumber(row.input_tokens);
    const cacheReadTokens = nonnegativeNumber(row.cache_read_tokens);
    const outputTokens = nonnegativeNumber(row.output_tokens);
    const step = {
      step: nonnegativeNumber(row.step_index),
      ts: Number.isFinite(ms) ? iso(ms) : '',
      contextTokens: freshInputTokens + cacheReadTokens,
      freshInputTokens,
      cacheReadTokens,
      outputTokens,
      model: string(row.model).trim() || 'unknown',
      cacheHitRate: 0,
      toolCalls: Array.isArray(row.tool_calls) ? row.tool_calls.length : 0,
      durationSec: null,
      tps: null,
    };
    step.cacheHitRate = cacheHitRate(step);
    steps.push(step);
    pendingPlanner = { step, ms };
  }

  return { steps, errorTimes, errorCount: errorTimes.length };
}

function validLocalId(value) {
  try { return assertConversationId(value); } catch { return undefined; }
}

async function safeDirectoryEntry(path) {
  const info = await lstat(path).catch(() => null);
  return info && !info.isSymbolicLink() && info.isDirectory() ? info : null;
}

async function safeTranscriptStat(brainDir, conversationId) {
  const sessionDir = join(brainDir, conversationId);
  if (!(await safeDirectoryEntry(sessionDir))) return null;
  const sysDir = join(sessionDir, '.system_generated');
  if (!(await safeDirectoryEntry(sysDir))) return null;
  const logsDir = join(sysDir, 'logs');
  if (!(await safeDirectoryEntry(logsDir))) return null;
  const path = join(logsDir, 'transcript.jsonl');
  const info = await lstat(path).catch(() => null);
  if (!info || info.isSymbolicLink() || !info.isFile()) return null;
  return { conversationId, path, mtimeMs: info.mtimeMs, size: info.size, ino: info.ino, dev: info.dev };
}

async function listTranscripts(localRoot, cutoffMs) {
  const brain = join(localRoot, 'brain');
  if (!(await safeDirectoryEntry(brain))) return { transcripts: [], skippedLarge: 0, skippedOverflow: 0 };
  const entries = await readdir(brain, { withFileTypes: true }).catch(() => []);
  const transcripts = [];
  let skippedLarge = 0;

  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || !validLocalId(entry.name)) continue;
    const info = await safeTranscriptStat(brain, entry.name);
    if (!info) continue;
    if (info.size > MAX_TRANSCRIPT_BYTES) {
      if (info.mtimeMs >= cutoffMs) skippedLarge++;
      continue;
    }
    if (info.mtimeMs >= cutoffMs) transcripts.push(info);
  }
  transcripts.sort((a, b) => b.mtimeMs - a.mtimeMs || a.conversationId.localeCompare(b.conversationId));
  const skippedOverflow = Math.max(0, transcripts.length - MAX_TRANSCRIPTS);
  return { transcripts: transcripts.slice(0, MAX_TRANSCRIPTS), skippedLarge, skippedOverflow };
}

async function readTranscriptCached(info, parsedCache) {
  const cached = parsedCache.get(info.path);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size && cached.ino === info.ino) {
    return cached.metrics;
  }
  let file;
  try {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
    file = await open(info.path, flags);
    const fdInfo = await file.stat();
    if (!fdInfo.isFile() || !fdInfo.size || fdInfo.size > MAX_TRANSCRIPT_BYTES) return null;
    if (info.ino && fdInfo.ino !== info.ino) return null;
    const buffer = Buffer.allocUnsafe(fdInfo.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const metrics = parseTranscriptMetrics(buffer.toString('utf8', 0, offset));
    if (parsedCache.size >= MAX_PARSED_CACHE) {
      const oldestKey = parsedCache.keys().next().value;
      if (oldestKey) parsedCache.delete(oldestKey);
    }
    parsedCache.set(info.path, { mtimeMs: fdInfo.mtimeMs, size: fdInfo.size, ino: fdInfo.ino, metrics });
    return metrics;
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

async function conversationTitles(adapter) {
  try {
    const rows = await adapter.localConversations(160, { includeArchived: true });
    return new Map(rows.map(row => [row.conversationId, string(row.title).trim()]));
  } catch { return new Map(); }
}

const tokenTotals = () => ({
  requests: 0, totalTokens: 0, freshInputTokens: 0, cacheReadTokens: 0, outputTokens: 0,
  estimatedCostUsd: 0, freshInputCostUsd: 0, cacheReadCostUsd: 0, outputCostUsd: 0, cacheSavedUsd: 0,
  tpsOutputTokens: 0, tpsDurationSec: 0, tpsSamples: 0, peakTps: 0,
});

function addStep(totals, step) {
  const cost = estimateStepCostUsd(step);
  totals.requests++;
  totals.totalTokens += step.contextTokens + step.outputTokens;
  totals.freshInputTokens += step.freshInputTokens;
  totals.cacheReadTokens += step.cacheReadTokens;
  totals.outputTokens += step.outputTokens;
  totals.estimatedCostUsd += cost.totalUsd;
  totals.freshInputCostUsd += cost.freshUsd;
  totals.cacheReadCostUsd += cost.cacheUsd;
  totals.outputCostUsd += cost.outputUsd;
  totals.cacheSavedUsd += cost.cacheSavedUsd;
  if (step.tps !== null && step.durationSec !== null && step.durationSec > 0) {
    totals.tpsOutputTokens += step.outputTokens;
    totals.tpsDurationSec += step.durationSec;
    totals.tpsSamples++;
    if (step.tps > totals.peakTps) totals.peakTps = step.tps;
  }
  return cost;
}

function avgTpsOf(totals) {
  return totals.tpsDurationSec > 0 ? Number((totals.tpsOutputTokens / totals.tpsDurationSec).toFixed(1)) : null;
}

function sessionContext(info, title, step) {
  const contextWindowTokens = contextWindowForModel(step.model);
  const contextPercent = Math.min(100, step.contextTokens * 100 / contextWindowTokens);
  const health = contextPercent < 35 ? 'fresh' : contextPercent < 65 ? 'warm' : contextPercent < 82 ? 'heavy' : 'critical';
  return {
    conversationId: info.conversationId, title, model: step.model, updatedAt: iso(info.mtimeMs),
    currentContextTokens: step.contextTokens, contextWindowTokens, contextPercent, health,
  };
}

function activeSessionFor(info, title, { steps, errorTimes }) {
  const latest = [...steps].reverse().find(s => s.contextTokens > 0) ?? steps.at(-1);
  const totals = tokenTotals();
  let toolCalls = 0;
  let latestTps = null;
  for (const step of steps) {
    addStep(totals, step);
    toolCalls += step.toolCalls;
    if (step.tps !== null) latestTps = step.tps;
  }
  const pointCount = Math.min(steps.length, MAX_TIMELINE_POINTS);
  const timeline = Array.from({ length: pointCount }, (_, index) => {
    const position = pointCount === 1 ? 0 : Math.round(index * (steps.length - 1) / (pointCount - 1));
    const { toolCalls: _toolCalls, ...point } = steps[position];
    return point;
  });
  return {
    ...sessionContext(info, title, latest),
    freshInputTokens: latest.freshInputTokens,
    cacheReadTokens: latest.cacheReadTokens,
    outputTokens: latest.outputTokens,
    sessionTotalTokens: totals.totalTokens,
    sessionCostUsd: roundUsd(totals.estimatedCostUsd),
    sessionCacheHitRate: cacheHitRate(totals),
    latestCacheHitRate: latest.cacheHitRate,
    requests: totals.requests,
    toolCalls,
    errorCount: errorTimes.length,
    latestTps,
    avgTps: avgTpsOf(totals),
    peakTps: totals.peakTps > 0 ? Number(totals.peakTps.toFixed(1)) : null,
    tpsSamples: totals.tpsSamples,
    timeline,
  };
}

function activityBuckets(cutoffMs, bucketCount, bucketMs) {
  return Array.from({ length: bucketCount }, (_, index) => {
    const startMs = cutoffMs + index * bucketMs;
    const endMs = startMs + bucketMs;
    const end = iso(endMs);
    const hourly = bucketMs === HOUR;
    return {
      key: hourly ? `${end.slice(0, 13)}:00:00.000Z` : end.slice(0, 10),
      label: hourly ? `${end.slice(11, 13)}:00` : `${end.slice(5, 7)}/${end.slice(8, 10)}`,
      startMs,
      endMs,
      requests: 0,
      totalTokens: 0,
      freshInputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    };
  });
}

async function transcriptTelemetry({ localRoot, adapter, nowMs, window, explicitId, preferredId, parsedCache }) {
  const [bucketCount, bucketMs] = WINDOWS[window];
  const cutoffMs = nowMs - bucketCount * bucketMs;
  const inWindow = ms => ms >= cutoffMs && ms <= nowMs;
  const activity = activityBuckets(cutoffMs, bucketCount, bucketMs);
  const [{ transcripts, skippedLarge, skippedOverflow }, titles] = await Promise.all([
    listTranscripts(localRoot, cutoffMs), conversationTitles(adapter),
  ]);
  const totals = tokenTotals();
  const topSessions = [];
  const modelTotals = new Map();
  let toolCalls = 0;
  let errorCount = 0;
  let activeSession = null;
  let fallbackActive = null;

  for (const info of transcripts) {
    const metrics = await readTranscriptCached(info, parsedCache);
    if (!metrics) continue;
    const { steps, errorTimes } = metrics;
    const title = titles.get(info.conversationId) || info.conversationId;
    if (steps.length) {
      if (info.conversationId === preferredId) activeSession = activeSessionFor(info, title, metrics);
      else if (!explicitId && !fallbackActive) fallbackActive = activeSessionFor(info, title, metrics);
    }
    errorCount += errorTimes.filter(inWindow).length;
    const sessionTotals = tokenTotals();
    let latest;
    let latestValidCtx;
    let latestTps = null;
    let peakContextTokens = 0;
    for (const step of steps) {
      const ms = timestamp(step.ts);
      if (!inWindow(ms)) continue;
      latest = step;
      if (step.contextTokens > 0) latestValidCtx = step;
      if (step.tps !== null) latestTps = step.tps;
      peakContextTokens = Math.max(peakContextTokens, step.contextTokens);
      toolCalls += step.toolCalls;
      const stepCost = addStep(totals, step);
      addStep(sessionTotals, step);
      const bucket = activity[Math.max(0, Math.min(bucketCount - 1, Math.ceil((ms - cutoffMs) / bucketMs) - 1))];
      bucket.requests++;
      bucket.totalTokens += step.contextTokens + step.outputTokens;
      bucket.freshInputTokens += step.freshInputTokens;
      bucket.cacheReadTokens += step.cacheReadTokens;
      bucket.outputTokens += step.outputTokens;
      bucket.estimatedCostUsd += stepCost.totalUsd;
      if (!modelTotals.has(step.model)) modelTotals.set(step.model, tokenTotals());
      addStep(modelTotals.get(step.model), step);
    }
    if (latest) {
      topSessions.push({
        ...sessionContext(info, title, latestValidCtx ?? latest),
        peakContextTokens,
        cacheHitRate: cacheHitRate(sessionTotals),
        requests: sessionTotals.requests,
        totalTokens: sessionTotals.totalTokens,
        estimatedCostUsd: roundUsd(sessionTotals.estimatedCostUsd),
        avgTps: avgTpsOf(sessionTotals),
        latestTps,
      });
    }
  }

  // If explicit/preferred session wasn't in the top-80 window scan, read ONLY that session without altering window aggregates
  if (!activeSession && preferredId) {
    const brain = join(localRoot, 'brain');
    const targetInfo = await safeTranscriptStat(brain, preferredId);
    if (targetInfo && targetInfo.size <= MAX_TRANSCRIPT_BYTES) {
      const metrics = await readTranscriptCached(targetInfo, parsedCache);
      if (metrics?.steps.length) {
        activeSession = activeSessionFor(targetInfo, titles.get(preferredId) || preferredId, metrics);
      }
    }
  }
  if (!activeSession && !explicitId) activeSession = fallbackActive;

  for (const bucket of activity) bucket.estimatedCostUsd = roundUsd(bucket.estimatedCostUsd);

  const summary = {
    totalRequests: totals.requests,
    totalSessions: topSessions.length,
    totalTokens: totals.totalTokens,
    freshInputTokens: totals.freshInputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    outputTokens: totals.outputTokens,
    estimatedCostUsd: roundUsd(totals.estimatedCostUsd),
    freshInputCostUsd: roundUsd(totals.freshInputCostUsd),
    cacheReadCostUsd: roundUsd(totals.cacheReadCostUsd),
    outputCostUsd: roundUsd(totals.outputCostUsd),
    cacheSavedUsd: roundUsd(totals.cacheSavedUsd),
    cacheHitRate: cacheHitRate(totals),
    toolCalls,
    errorCount,
    errorRate: totals.requests ? clampFraction(errorCount / totals.requests) : 0,
    avgTps: avgTpsOf(totals),
    peakTps: totals.peakTps > 0 ? Number(totals.peakTps.toFixed(1)) : null,
    tpsSamples: totals.tpsSamples,
    skippedSessions: skippedLarge + skippedOverflow,
  };
  const models = [...modelTotals].sort(([, a], [, b]) => b.totalTokens - a.totalTokens).slice(0, 8)
    .map(([model, data]) => ({
      model,
      displayName: displayNameForModel(model),
      requests: data.requests,
      totalTokens: data.totalTokens,
      freshInputTokens: data.freshInputTokens,
      cacheReadTokens: data.cacheReadTokens,
      outputTokens: data.outputTokens,
      estimatedCostUsd: roundUsd(data.estimatedCostUsd),
      cacheHitRate: cacheHitRate(data),
      avgTps: avgTpsOf(data),
      share: data.totalTokens / totals.totalTokens || 0,
    }));
  topSessions.sort((a, b) => b.peakContextTokens - a.peakContextTokens);
  return { summary, activeSession, models, activity, topSessions: topSessions.slice(0, 8) };
}

export function createTelemetryService({ store, adapter, env = process.env, localRoot, execQuota = run, now = () => Date.now() }) {
  let cachedQuota;
  let pendingQuota;
  const parsedCache = new Map();

  async function fetchQuota() {
    try {
      const dirs = providerSearchDirs(env);
      const agy = findProviderExecutable('agy', dirs, env);
      if (!agy) return unavailableQuota();
      const [command, args, options] = providerInvocation(agy, ['usage', '--json'], env);
      const { stdout } = await execQuota(command, args, {
        ...options, env: withPath(env, dirs.join(delimiter)), timeout: 12_000, maxBuffer: 256 * 1024, windowsHide: true,
      });
      return parseQuotaOutput(stdout, now());
    } catch { return unavailableQuota(); }
  }

  async function getQuota(refresh, nowMs) {
    if (pendingQuota) return pendingQuota.then(snapshot => hydrateQuotaSnapshot(snapshot, now()));
    if (!refresh && cachedQuota && nowMs - cachedQuota.at < QUOTA_TTL && !quotaSnapshotExpired(cachedQuota.value, nowMs)) {
      return hydrateQuotaSnapshot(cachedQuota.value, nowMs);
    }
    pendingQuota = fetchQuota().then(value => {
      cachedQuota = { at: now(), value };
      return value;
    }).finally(() => { pendingQuota = undefined; });
    const fresh = await pendingQuota;
    return hydrateQuotaSnapshot(fresh, now());
  }

  return {
    async getTelemetry({ window = '7d', conversationId, refreshQuota = false } = {}) {
      const nowMs = now();
      const generatedAt = iso(nowMs);
      if (!store.getSettings().monitorEnabled) return { enabled: false, generatedAt, window };
      if (!Object.hasOwn(WINDOWS, window)) throw new RangeError(`Unsupported telemetry window: ${window}`);
      const explicitId = conversationId === undefined ? undefined : assertConversationId(conversationId);
      const preferredId = explicitId ?? validLocalId(env.ANTIGRAVITY_CONVERSATION_ID);
      const [quota, telemetry] = await Promise.all([
        getQuota(refreshQuota === true, nowMs),
        transcriptTelemetry({ localRoot: localRoot ?? localDataRoot(env), adapter, nowMs, window, explicitId, preferredId, parsedCache }),
      ]);
      return { enabled: true, generatedAt, window, quota, ...telemetry };
    },
  };
}
