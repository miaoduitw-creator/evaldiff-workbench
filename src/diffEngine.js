'use strict';

const fs = require('fs');
const readline = require('readline');
const path = require('path');

const FREE_ROW_LIMIT = 20;

const DEFAULTS = Object.freeze({
  maxFileSizeMB: 200,
  maxBufferedBytes: 64 * 1024 * 1024, // 64 MB circuit breaker
  maxFieldChars: 8000,
  maxMalformedDetails: 100,
  scoreRegressionThreshold: 0.001,
  pageSize: 50,
  freeDiffRowLimit: FREE_ROW_LIMIT
});

function round(value, decimals = 4) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return null;
  }
  const factor = 10 ** decimals;
  const sign = value < 0 ? -1 : 1;
  const result = (sign * Math.round((Math.abs(value) + Number.EPSILON) * factor)) / factor;
  return result === 0 ? 0 : result;
}

function escapeHtml(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateText(text, maxChars) {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`,
    truncated: true
  };
}

function stringifyField(val, maxChars) {
  if (val === undefined || val === null) {
    return { text: '', truncated: false };
  }
  let rawStr;
  if (typeof val === 'string') {
    rawStr = val;
  } else if (Array.isArray(val)) {
    // Support OpenAI messages array format cleanly
    const looksLikeMessages = val.every(
      (m) => m && typeof m === 'object' && ('role' in m || 'content' in m)
    );
    if (looksLikeMessages) {
      rawStr = val
        .map((m) => `[${m.role || 'msg'}]: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`)
        .join('\n');
    } else {
      rawStr = JSON.stringify(val);
    }
  } else if (typeof val === 'object') {
    rawStr = JSON.stringify(val);
  } else {
    rawStr = String(val);
  }
  return truncateText(rawStr, maxChars);
}

function pickFirst(obj, keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined && obj[key] !== null) {
      return obj[key];
    }
  }
  return undefined;
}

function extractScore(obj) {
  const numericKeys = ['score', 'grade', 'eval_score', 'value', 'rating', 'accuracy', 'f1'];
  for (const key of numericKeys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined && obj[key] !== null && obj[key] !== '') {
      const n = Number(obj[key]);
      if (Number.isFinite(n)) {
        return n;
      }
    }
  }
  const boolKeys = ['pass', 'passed', 'is_pass', 'correct', 'success'];
  for (const key of boolKeys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && typeof obj[key] === 'boolean') {
      return obj[key] ? 1 : 0;
    }
  }
  // Support Langfuse exported `scores: [{ name, value }]` arrays
  if (Array.isArray(obj.scores) && obj.scores.length > 0) {
    const vals = [];
    for (const s of obj.scores) {
      if (s && typeof s === 'object') {
        const v = s.value !== undefined ? s.value : s.score;
        if (typeof v === 'number' && Number.isFinite(v)) {
          vals.push(v);
        } else if (typeof v === 'boolean') {
          vals.push(v ? 1 : 0);
        }
      }
    }
    if (vals.length > 0) {
      return round(vals.reduce((a, b) => a + b, 0) / vals.length, 4);
    }
  }
  return null;
}

function cleanReasonText(text, maxChars = 280) {
  if (typeof text !== 'string') {
    return null;
  }
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) {
    return null;
  }
  if (compact.length <= maxChars) {
    return compact;
  }
  return `${compact.slice(0, Math.max(1, maxChars - 3))}...`;
}

function extractReason(obj, maxChars = 280) {
  const topKeys = ['reason', 'comment', 'rationale', 'explanation', 'judge_reason', 'judgeReason', 'feedback'];
  for (const key of topKeys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && typeof obj[key] === 'string') {
      const cleaned = cleanReasonText(obj[key], maxChars);
      if (cleaned) {
        return cleaned;
      }
    }
  }
  if (Array.isArray(obj.scores) && obj.scores.length > 0) {
    // Prefer comment from the lowest/failing score entry when multiple Langfuse scores exist
    const withComment = [];
    for (const s of obj.scores) {
      if (!s || typeof s !== 'object') continue;
      const rawTxt = s.comment ?? s.reason ?? s.rationale ?? s.explanation;
      const cleaned = cleanReasonText(rawTxt, maxChars);
      if (cleaned) {
        const numericVal = typeof s.value === 'number' ? s.value : (typeof s.score === 'number' ? s.score : Infinity);
        withComment.push({ val: numericVal, text: cleaned });
      }
    }
    if (withComment.length > 0) {
      withComment.sort((a, b) => a.val - b.val);
      return withComment[0].text;
    }
  }
  return null;
}

function extractNumber(obj, keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined && obj[key] !== null && obj[key] !== '') {
      const n = Number(obj[key]);
      if (Number.isFinite(n)) {
        return n;
      }
    }
  }
  return null;
}

function extractTokens(obj) {
  const direct = extractNumber(obj, ['total_tokens', 'tokens', 'token_count', 'totalTokens']);
  if (direct !== null) {
    return direct;
  }
  if (obj.usage && typeof obj.usage === 'object') {
    const usageTotal = extractNumber(obj.usage, ['total_tokens', 'totalTokens', 'total']);
    if (usageTotal !== null) {
      return usageTotal;
    }
    const p = extractNumber(obj.usage, ['prompt_tokens', 'input_tokens', 'input']);
    const c = extractNumber(obj.usage, ['completion_tokens', 'output_tokens', 'output']);
    if (p !== null || c !== null) {
      return (p || 0) + (c || 0);
    }
  }
  const topP = extractNumber(obj, ['prompt_tokens', 'input_tokens']);
  const topC = extractNumber(obj, ['completion_tokens', 'output_tokens']);
  if (topP !== null || topC !== null) {
    return (topP || 0) + (topC || 0);
  }
  return null;
}

function isInconclusiveRaw(obj) {
  if (!obj || typeof obj !== 'object') {
    return false;
  }
  const statusKeys = ['status', 'label', 'result', 'verdict'];
  const inconclusiveWords = new Set(['inconclusive', 'skipped', 'skip', 'abstained', 'indeterminate']);
  for (const key of statusKeys) {
    if (typeof obj[key] === 'string' && inconclusiveWords.has(obj[key].trim().toLowerCase())) {
      return true;
    }
  }
  const nullablePassKeys = ['passed', 'pass', 'is_pass'];
  for (const key of nullablePassKeys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] === null) {
      return true;
    }
  }
  return false;
}

function normalizeRecord(raw, lineNumber, maxFieldChars = DEFAULTS.maxFieldChars) {
  const rawId = pickFirst(raw, [
    'id',
    'case_id',
    'caseId',
    'sample_id',
    'example_id',
    'datasetItemId',
    'dataset_item_id',
    'itemId',
    'item_id',
    'traceId',
    'trace_id',
    'observationId',
    'observation_id',
    'index',
    'idx'
  ]);
  const id = rawId !== undefined && String(rawId).trim() !== '' ? String(rawId).trim() : `row-${lineNumber}`;

  const promptVal = pickFirst(raw, ['prompt', 'input', 'question', 'query', 'user_prompt', 'messages']);
  const outputVal = pickFirst(raw, ['output', 'response', 'completion', 'answer', 'prediction', 'actual']);
  const expectedVal = pickFirst(raw, ['expected', 'expectedOutput', 'expected_output', 'reference', 'ground_truth', 'target', 'ideal']);

  const promptRes = stringifyField(promptVal, maxFieldChars);
  const outputRes = stringifyField(outputVal, maxFieldChars);
  const expectedRes = stringifyField(expectedVal, maxFieldChars);

  const score = extractScore(raw);
  const inconclusive = isInconclusiveRaw(raw);
  const reason = extractReason(raw);
  const latencyMs = extractNumber(raw, ['latency_ms', 'latencyMs', 'duration_ms', 'durationMs', 'elapsed_ms', 'latency']);
  const tokens = extractTokens(raw);
  const model = pickFirst(raw, ['model', 'model_name', 'modelName']);

  return {
    id,
    lineNumber,
    prompt: promptRes.text,
    output: outputRes.text,
    expected: expectedRes.text,
    score: inconclusive ? null : score,
    inconclusive,
    reason,
    latencyMs,
    tokens,
    model: model !== undefined ? String(model) : null,
    fieldTruncated: promptRes.truncated || outputRes.truncated || expectedRes.truncated
  };
}

function estimateRecordBytes(rec) {
  // Approximate UTF-16 in-memory footprint in V8
  return (
    (rec.id.length + rec.prompt.length + rec.output.length + rec.expected.length) * 2 +
    192
  );
}

/**
 * Strictly read-only streaming JSONL parser with file size & memory circuit breakers.
 */
async function streamParseJsonl(filePath, options = {}) {
  const maxFileSizeMB = options.maxFileSizeMB ?? DEFAULTS.maxFileSizeMB;
  const maxBufferedBytes = options.maxBufferedBytes ?? DEFAULTS.maxBufferedBytes;
  const maxFieldChars = options.maxFieldChars ?? DEFAULTS.maxFieldChars;
  const maxRecords = options.maxRecords ?? Infinity;
  const maxMalformedDetails = options.maxMalformedDetails ?? DEFAULTS.maxMalformedDetails;

  const stat = await fs.promises.stat(filePath);
  const maxFileSizeBytes = maxFileSizeMB * 1024 * 1024;
  if (stat.size > maxFileSizeBytes) {
    const err = new Error(
      `File "${path.basename(filePath)}" is ${(stat.size / (1024 * 1024)).toFixed(1)} MB, exceeding the ${maxFileSizeMB} MB safety limit.`
    );
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  const records = [];
  const malformedLines = [];
  let malformedCount = 0;
  let totalLines = 0;
  let blankLines = 0;
  let bufferedBytes = 0;
  let truncated = false;
  let truncationReason = null;

  const stream = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 64 * 1024 });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
      totalLines += 1;
      const trimmed = line.trim();
      if (!trimmed) {
        blankLines += 1;
        continue;
      }

      if (records.length >= maxRecords) {
        truncated = true;
        truncationReason = 'RECORD_LIMIT';
        break;
      }

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (parseErr) {
        malformedCount += 1;
        if (malformedLines.length < maxMalformedDetails) {
          malformedLines.push({
            lineNumber: totalLines,
            rawPreview: trimmed.slice(0, 160),
            error: parseErr.message
          });
        }
        continue;
      }

      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        malformedCount += 1;
        if (malformedLines.length < maxMalformedDetails) {
          malformedLines.push({
            lineNumber: totalLines,
            rawPreview: trimmed.slice(0, 160),
            error: 'JSON line must be an object'
          });
        }
        continue;
      }

      const normalized = normalizeRecord(parsed, totalLines, maxFieldChars);
      const recBytes = estimateRecordBytes(normalized);

      if (bufferedBytes + recBytes > maxBufferedBytes && records.length > 0) {
        truncated = true;
        truncationReason = 'MEMORY_LIMIT';
        break;
      }

      bufferedBytes += recBytes;
      records.push(normalized);
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  return {
    filePath,
    fileName: path.basename(filePath),
    fileSizeBytes: stat.size,
    records,
    validCount: records.length,
    malformedCount,
    malformedLines,
    totalLines,
    blankLines,
    bufferedBytes,
    truncated,
    truncationReason
  };
}

/**
 * Lightweight word-level diff capped for fast Extension Host execution.
 */
function computeWordDiff(baselineText, candidateText, maxTokens = 220) {
  const a = (baselineText || '').trim();
  const b = (candidateText || '').trim();

  if (a === b) {
    return a ? [{ type: 'equal', value: a }] : [];
  }
  if (!a) {
    return [{ type: 'added', value: b }];
  }
  if (!b) {
    return [{ type: 'removed', value: a }];
  }

  const tokensA = a.split(/(\s+)/);
  const tokensB = b.split(/(\s+)/);

  // Fast fallback for very long texts to guarantee < 1ms per card
  if (tokensA.length > maxTokens || tokensB.length > maxTokens) {
    let prefix = 0;
    const minLen = Math.min(tokensA.length, tokensB.length);
    while (prefix < minLen && tokensA[prefix] === tokensB[prefix]) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < minLen - prefix &&
      tokensA[tokensA.length - 1 - suffix] === tokensB[tokensB.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    const parts = [];
    if (prefix > 0) {
      parts.push({ type: 'equal', value: tokensA.slice(0, prefix).join('') });
    }
    const midA = tokensA.slice(prefix, tokensA.length - suffix).join('');
    const midB = tokensB.slice(prefix, tokensB.length - suffix).join('');
    if (midA) {
      parts.push({ type: 'removed', value: midA });
    }
    if (midB) {
      parts.push({ type: 'added', value: midB });
    }
    if (suffix > 0) {
      parts.push({ type: 'equal', value: tokensA.slice(tokensA.length - suffix).join('') });
    }
    return parts;
  }

  // Standard LCS DP over bounded token arrays
  const n = tokensA.length;
  const m = tokensB.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (tokensA[i] === tokensB[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const rawSegments = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (tokensA[i] === tokensB[j]) {
      rawSegments.push({ type: 'equal', value: tokensA[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rawSegments.push({ type: 'removed', value: tokensA[i] });
      i += 1;
    } else {
      rawSegments.push({ type: 'added', value: tokensB[j] });
      j += 1;
    }
  }
  while (i < n) {
    rawSegments.push({ type: 'removed', value: tokensA[i++] });
  }
  while (j < m) {
    rawSegments.push({ type: 'added', value: tokensB[j++] });
  }

  // Merge adjacent segments of the same type
  const merged = [];
  for (const seg of rawSegments) {
    const last = merged[merged.length - 1];
    if (last && last.type === seg.type) {
      last.value += seg.value;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

function classifyStatus(baseRec, candRec, threshold) {
  if (!baseRec && candRec) {
    if (candRec.inconclusive) {
      return { status: 'inconclusive', scoreDelta: null };
    }
    return { status: 'added', scoreDelta: null };
  }
  if (baseRec && !candRec) {
    return { status: 'removed', scoreDelta: null };
  }
  if (candRec.inconclusive || baseRec.inconclusive) {
    return { status: 'inconclusive', scoreDelta: null };
  }
  if (baseRec.score === null || candRec.score === null) {
    return { status: 'unscored', scoreDelta: null };
  }
  const delta = candRec.score - baseRec.score;
  if (delta < -threshold) {
    return { status: 'regression', scoreDelta: round(delta, 4) };
  }
  if (delta > threshold) {
    return { status: 'improvement', scoreDelta: round(delta, 4) };
  }
  return { status: 'unchanged', scoreDelta: round(delta, 4) };
}

/**
 * Compares two read-only Eval JSONL files (Baseline vs Candidate) and produces
 * per-case diff records + aggregate regression statistics.
 */
async function compareEvalFiles(baselinePath, candidatePath, options = {}) {
  const threshold = options.scoreRegressionThreshold ?? DEFAULTS.scoreRegressionThreshold;
  const maxCases = options.maxCases ?? Infinity; // Free tier sets e.g. 100; Pro sets Infinity

  const parseOpts = {
    maxFileSizeMB: options.maxFileSizeMB ?? DEFAULTS.maxFileSizeMB,
    maxBufferedBytes: options.maxBufferedBytes ?? DEFAULTS.maxBufferedBytes,
    maxFieldChars: options.maxFieldChars ?? DEFAULTS.maxFieldChars
  };

  const [baseline, candidate] = await Promise.all([
    streamParseJsonl(baselinePath, parseOpts),
    streamParseJsonl(candidatePath, parseOpts)
  ]);

  const baseMap = new Map();
  const orderedIds = [];
  const seenIds = new Set();

  for (const rec of baseline.records) {
    baseMap.set(rec.id, rec);
    if (!seenIds.has(rec.id)) {
      seenIds.add(rec.id);
      orderedIds.push(rec.id);
    }
  }

  const candMap = new Map();
  for (const rec of candidate.records) {
    candMap.set(rec.id, rec);
    if (!seenIds.has(rec.id)) {
      seenIds.add(rec.id);
      orderedIds.push(rec.id);
    }
  }

  const totalAvailableCases = orderedIds.length;
  const freeTierCapped = Number.isFinite(maxCases) && totalAvailableCases > maxCases;
  const activeIds = freeTierCapped ? orderedIds.slice(0, maxCases) : orderedIds;
  const hiddenIds = freeTierCapped ? orderedIds.slice(maxCases) : [];

  const missingCaseIds = [];
  const inconclusiveCaseIds = [];
  for (const oid of orderedIds) {
    const ob = baseMap.get(oid) || null;
    const oc = candMap.get(oid) || null;
    if (ob && !oc) {
      missingCaseIds.push(oid);
    } else if ((ob && ob.inconclusive) || (oc && oc.inconclusive)) {
      inconclusiveCaseIds.push(oid);
    }
  }

  let hiddenRegressionsCount = 0;
  let hiddenImprovementsCount = 0;
  let hiddenInconclusiveCount = 0;
  let hiddenRemovedCount = 0;
  let hiddenAddedCount = 0;
  for (const hid of hiddenIds) {
    const hb = baseMap.get(hid) || null;
    const hc = candMap.get(hid) || null;
    const hStatus = classifyStatus(hb, hc, threshold).status;
    if (hStatus === 'regression') hiddenRegressionsCount += 1;
    else if (hStatus === 'improvement') hiddenImprovementsCount += 1;
    else if (hStatus === 'inconclusive') hiddenInconclusiveCount += 1;
    else if (hStatus === 'removed') hiddenRemovedCount += 1;
    else if (hStatus === 'added') hiddenAddedCount += 1;
  }

  const cases = [];
  let matchedCases = 0;
  let addedCases = 0;
  let removedCases = 0;
  let improvements = 0;
  let regressions = 0;
  let inconclusive = 0;
  let unchanged = 0;
  let unscored = 0;

  let baseScoreSum = 0;
  let candScoreSum = 0;
  let scoreDeltaSum = 0;
  let scoredMatched = 0;

  let baseLatSum = 0;
  let candLatSum = 0;
  let latDeltaSum = 0;
  let latencyMatched = 0;

  let baseTokenSum = 0;
  let candTokenSum = 0;
  let tokenDeltaSum = 0;
  let tokenMatched = 0;

  for (const id of activeIds) {
    const baseRec = baseMap.get(id) || null;
    const candRec = candMap.get(id) || null;
    const { status, scoreDelta } = classifyStatus(baseRec, candRec, threshold);

    let latencyDeltaMs = null;
    let tokenDelta = null;

    if (baseRec && candRec) {
      matchedCases += 1;
      if (status === 'improvement') improvements += 1;
      else if (status === 'regression') regressions += 1;
      else if (status === 'inconclusive') inconclusive += 1;
      else if (status === 'unchanged') unchanged += 1;
      else unscored += 1;

      if (status !== 'inconclusive' && baseRec.score !== null && candRec.score !== null) {
        scoredMatched += 1;
        baseScoreSum += baseRec.score;
        candScoreSum += candRec.score;
        scoreDeltaSum += candRec.score - baseRec.score;
      }

      if (baseRec.latencyMs !== null && candRec.latencyMs !== null) {
        latencyMatched += 1;
        baseLatSum += baseRec.latencyMs;
        candLatSum += candRec.latencyMs;
        const dLat = candRec.latencyMs - baseRec.latencyMs;
        latDeltaSum += dLat;
        latencyDeltaMs = round(dLat, 2);
      }

      if (baseRec.tokens !== null && candRec.tokens !== null) {
        tokenMatched += 1;
        baseTokenSum += baseRec.tokens;
        candTokenSum += candRec.tokens;
        const dTok = candRec.tokens - baseRec.tokens;
        tokenDeltaSum += dTok;
        tokenDelta = round(dTok, 2);
      }
    } else if (candRec) {
      if (status === 'inconclusive') {
        inconclusive += 1;
      } else {
        addedCases += 1;
      }
    } else if (baseRec) {
      removedCases += 1;
    }

    const prompt = (candRec && candRec.prompt) || (baseRec && baseRec.prompt) || '';
    const expected = (candRec && candRec.expected) || (baseRec && baseRec.expected) || '';
    const baselineOutput = baseRec ? baseRec.output : '';
    const candidateOutput = candRec ? candRec.output : '';

    cases.push({
      id,
      status,
      candidateOnly: !baseRec && Boolean(candRec),
      prompt,
      expected,
      baselineOutput,
      candidateOutput,
      baselineScore: baseRec ? baseRec.score : null,
      candidateScore: candRec ? candRec.score : null,
      scoreDelta,
      baselineReason: baseRec ? baseRec.reason : null,
      candidateReason: candRec ? candRec.reason : null,
      reason: (candRec && candRec.reason) || (baseRec && baseRec.reason) || null,
      baselineLatencyMs: baseRec ? baseRec.latencyMs : null,
      candidateLatencyMs: candRec ? candRec.latencyMs : null,
      latencyDeltaMs,
      baselineTokens: baseRec ? baseRec.tokens : null,
      candidateTokens: candRec ? candRec.tokens : null,
      tokenDelta,
      baselineLine: baseRec ? baseRec.lineNumber : null,
      candidateLine: candRec ? candRec.lineNumber : null,
      textDiff: computeWordDiff(baselineOutput, candidateOutput)
    });
  }

  const summary = {
    baselineFile: baseline.fileName,
    candidateFile: candidate.fileName,
    totalCases: cases.length,
    totalAvailableCases,
    hiddenCasesCount: Math.max(0, totalAvailableCases - cases.length),
    hiddenRegressionsCount,
    hiddenImprovementsCount,
    hiddenInconclusiveCount,
    hiddenRemovedCount,
    totalRegressionsAll: regressions + hiddenRegressionsCount,
    freeTierCapped,
    matchedCases,
    scoredMatched,
    addedCases,
    addedCount: addedCases + hiddenAddedCount,
    removedCases,
    removedCount: missingCaseIds.length,
    missingCaseIds,
    inconclusive,
    inconclusiveCount: inconclusiveCaseIds.length,
    inconclusiveCaseIds,
    improvements,
    regressions,
    unchanged,
    unscored,
    winRate: scoredMatched > 0 ? round(improvements / scoredMatched, 4) : 0,
    regressionRate: scoredMatched > 0 ? round(regressions / scoredMatched, 4) : 0,
    netWinRate: scoredMatched > 0 ? round((improvements - regressions) / scoredMatched, 4) : 0,
    avgBaselineScore: scoredMatched > 0 ? round(baseScoreSum / scoredMatched, 4) : null,
    avgCandidateScore: scoredMatched > 0 ? round(candScoreSum / scoredMatched, 4) : null,
    avgScoreDelta: scoredMatched > 0 ? round(scoreDeltaSum / scoredMatched, 4) : null,
    avgBaselineLatencyMs: latencyMatched > 0 ? round(baseLatSum / latencyMatched, 2) : null,
    avgCandidateLatencyMs: latencyMatched > 0 ? round(candLatSum / latencyMatched, 2) : null,
    avgLatencyDeltaMs: latencyMatched > 0 ? round(latDeltaSum / latencyMatched, 2) : null,
    totalBaselineTokens: tokenMatched > 0 ? baseTokenSum : null,
    totalCandidateTokens: tokenMatched > 0 ? candTokenSum : null,
    avgTokenDelta: tokenMatched > 0 ? round(tokenDeltaSum / tokenMatched, 2) : null,
    baselineMalformedCount: baseline.malformedCount,
    candidateMalformedCount: candidate.malformedCount,
    baselineTruncated: baseline.truncated,
    baselineTruncationReason: baseline.truncationReason,
    candidateTruncated: candidate.truncated,
    candidateTruncationReason: candidate.truncationReason
  };

  return {
    summary,
    cases,
    diagnostics: {
      baselineMalformed: baseline.malformedLines,
      candidateMalformed: candidate.malformedLines
    }
  };
}

const STATUS_PRIORITY = Object.freeze({
  regression: 0,
  removed: 1,
  inconclusive: 2,
  added: 3,
  improvement: 4,
  unchanged: 5,
  unscored: 6
});

/**
 * Filters, searches, sorts, and paginates diff cases strictly in the Extension Host.
 * Only a single page slice is ever sent to the Webview (Anti-OOM).
 */
function queryDiffCases(diffResult, query = {}) {
  const statusFilter = query.status || 'all';
  const reviewFilter = query.reviewStatus || 'all';
  const search = (query.search || '').trim().toLowerCase();
  const sortBy = query.sortBy || 'regressionFirst';
  const pageSize = Math.max(1, Math.min(200, Number(query.pageSize) || DEFAULTS.pageSize));
  const reviews = query.reviews || {};

  let filtered = diffResult.cases.filter((item) => {
    if (statusFilter !== 'all' && item.status !== statusFilter) {
      return false;
    }
    const rev = reviews[item.id] || 'unreviewed';
    if (reviewFilter !== 'all' && rev !== reviewFilter) {
      return false;
    }
    if (search) {
      const haystack = `${item.id}\n${item.prompt}\n${item.baselineOutput}\n${item.candidateOutput}`.toLowerCase();
      if (!haystack.includes(search)) {
        return false;
      }
    }
    return true;
  });

  filtered = filtered.slice();
  filtered.sort((a, b) => {
    if (sortBy === 'scoreDeltaAsc') {
      const da = a.scoreDelta === null ? Infinity : a.scoreDelta;
      const db = b.scoreDelta === null ? Infinity : b.scoreDelta;
      return da - db;
    }
    if (sortBy === 'scoreDeltaDesc') {
      const da = a.scoreDelta === null ? -Infinity : a.scoreDelta;
      const db = b.scoreDelta === null ? -Infinity : b.scoreDelta;
      return db - da;
    }
    if (sortBy === 'latencyDeltaDesc') {
      const da = a.latencyDeltaMs === null ? -Infinity : a.latencyDeltaMs;
      const db = b.latencyDeltaMs === null ? -Infinity : b.latencyDeltaMs;
      return db - da;
    }
    if (sortBy === 'id') {
      return a.id.localeCompare(b.id, undefined, { numeric: true });
    }
    // Default: regressionFirst (regressions sorted worst-first)
    const pa = STATUS_PRIORITY[a.status] ?? 99;
    const pb = STATUS_PRIORITY[b.status] ?? 99;
    if (pa !== pb) {
      return pa - pb;
    }
    if (a.status === 'regression' && b.status === 'regression') {
      return (a.scoreDelta ?? 0) - (b.scoreDelta ?? 0);
    }
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });

  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const page = Math.max(1, Math.min(totalPages, Number(query.page) || 1));
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize).map((item) => ({
    ...item,
    reviewStatus: reviews[item.id] || 'unreviewed'
  }));

  return {
    page,
    pageSize,
    totalFiltered,
    totalPages,
    items
  };
}

function renderDiffSegmentsHtml(segments) {
  return segments
    .map((seg) => {
      const safe = escapeHtml(seg.value);
      if (seg.type === 'added') {
        return `<ins class="diff-add">${safe}</ins>`;
      }
      if (seg.type === 'removed') {
        return `<del class="diff-del">${safe}</del>`;
      }
      return safe;
    })
    .join('');
}

const CLI_HTML_PREVIEW_UPGRADE_NOTICE =
  'Preview limited to 10 cases. Live 120-row Pro demo: https://evaldiff.miaodui.workers.dev/pro-report-demo.html · Unlock unlimited CI HTML audit reports — $9 First-10 Founding Price (69% off $29 · Limited to first 10 buyers · One-Time forever) or $49 Team 5-Seats (50% off $99 · First 5 teams) · Instant offline key · 30-day no-questions-asked refund · 100% local (zero prompt upload): https://evaldiff.miaodui.workers.dev/#pricing';

/**
 * Generates a standalone, XSS-safe, interactive offline HTML Regression Audit Report.
 * Supports Free previewLimit (e.g. 10 cases sorted regressions-first) and Pro unlimited mode.
 */
function generateHtmlReport(diffResult, reviews = {}, options = {}) {
  const s = diffResult.summary;
  const generatedAt = options.generatedAt || new Date().toISOString();
  const title = options.title || `EvalDiff Regression Report — ${s.baselineFile} vs ${s.candidateFile}`;
  const ciGate = options.ciGate || null;
  const previewLimit =
    Number.isFinite(Number(options.previewLimit)) && Number(options.previewLimit) > 0
      ? Number(options.previewLimit)
      : null;

  const sortedCases = diffResult.cases.slice().sort((a, b) => {
    const pa = STATUS_PRIORITY[a.status] ?? 99;
    const pb = STATUS_PRIORITY[b.status] ?? 99;
    if (pa !== pb) return pa - pb;
    if (a.status === 'regression' && b.status === 'regression') {
      return (a.scoreDelta ?? 0) - (b.scoreDelta ?? 0);
    }
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });

  const isPreviewCapped = previewLimit !== null && sortedCases.length > previewLimit;
  const renderedCases = isPreviewCapped ? sortedCases.slice(0, previewLimit) : sortedCases;
  const remainingHidden = Math.max(0, sortedCases.length - renderedCases.length);

  const ciBannerHtml = ciGate
    ? `<div class="ci-banner ${ciGate.passed ? 'ci-pass' : 'ci-fail'}"><strong>CI Regression Gate: ${escapeHtml(ciGate.status)}</strong> — ${escapeHtml(ciGate.summaryLabel)}</div>`
    : '';

  const previewBannerHtml = previewLimit !== null
    ? `<div class="preview-banner"><strong>Free CI Preview (${renderedCases.length} of ${sortedCases.length} cases shown${remainingHidden > 0 ? ` · ${remainingHidden} more hidden` : ''})</strong> — ${escapeHtml(CLI_HTML_PREVIEW_UPGRADE_NOTICE)} <a href="https://evaldiff.miaodui.workers.dev/pro-report-demo.html" target="_blank" rel="noopener">🔍 Preview 120-Row Pro Report</a> · <a href="https://evaldiff.miaodui.workers.dev/#pricing" target="_blank" rel="noopener">Unlock $9 First-10 Pro (69% off $29)</a></div>`
    : '';

  const missingIds = Array.isArray(s.missingCaseIds) ? s.missingCaseIds : [];
  const missingBannerHtml = missingIds.length > 0
    ? `<div class="missing-banner"><strong>Removed / Missing Baseline Cases (${missingIds.length}):</strong> <code>${escapeHtml(missingIds.join(', '))}</code></div>`
    : '';

  const rowsHtml = renderedCases
    .map((c) => {
      const rev = reviews[c.id] || 'unreviewed';
      const deltaLabel = c.scoreDelta !== null ? `${c.scoreDelta > 0 ? '+' : ''}${c.scoreDelta}` : 'N/A';
      const latLabel = c.latencyDeltaMs !== null ? `${c.latencyDeltaMs > 0 ? '+' : ''}${c.latencyDeltaMs} ms` : 'N/A';
      const tokLabel = c.tokenDelta !== null ? `${c.tokenDelta > 0 ? '+' : ''}${c.tokenDelta}` : 'N/A';
      const newPill = c.candidateOnly ? ' <span class="badge badge-added">NEW</span>' : '';
      const reasonHtml = c.reason ? `<div class="reason-note">Reason: ${escapeHtml(c.reason)}</div>` : '';
      return `
      <tr class="eval-row row-${escapeHtml(c.status)}" data-status="${escapeHtml(c.status)}">
        <td><code>${escapeHtml(c.id)}</code></td>
        <td><span class="badge badge-${escapeHtml(c.status)}">${escapeHtml(c.status.toUpperCase())}</span>${newPill}</td>
        <td>${c.baselineScore !== null ? c.baselineScore : '—'} → ${c.candidateScore !== null ? c.candidateScore : '—'} <strong>(${escapeHtml(deltaLabel)})</strong></td>
        <td>${escapeHtml(latLabel)}</td>
        <td>${escapeHtml(tokLabel)}</td>
        <td><span class="rev rev-${escapeHtml(rev)}">${escapeHtml(rev.toUpperCase())}</span></td>
        <td class="pre-cell">${escapeHtml(c.prompt)}</td>
        <td class="pre-cell">${renderDiffSegmentsHtml(c.textDiff)}${reasonHtml}</td>
      </tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 24px; background: #0f172a; color: #e2e8f0; }
    h1 { font-size: 22px; margin-bottom: 4px; }
    a { color: #38bdf8; }
    .meta { color: #94a3b8; font-size: 13px; margin-bottom: 16px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .kpi { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 12px 14px; }
    .kpi-label { font-size: 11px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.4px; }
    .kpi-val { font-size: 21px; font-weight: 700; margin-top: 4px; }
    .neg { color: #f87171; }
    .pos { color: #4ade80; }
    .warn { color: #fbbf24; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
    .fbtn { background: #1e293b; color: #cbd5e1; border: 1px solid #334155; border-radius: 6px; padding: 6px 12px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .fbtn.active { background: #0284c7; border-color: #38bdf8; color: #fff; }
    .fsearch { flex: 1; min-width: 220px; background: #0b1220; color: #e2e8f0; border: 1px solid #334155; border-radius: 6px; padding: 6px 10px; font-size: 12.5px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; background: #1e293b; border-radius: 8px; overflow: hidden; }
    th, td { border-bottom: 1px solid #334155; padding: 10px; text-align: left; vertical-align: top; }
    th { background: #0b1220; color: #cbd5e1; position: sticky; top: 0; }
    .pre-cell { white-space: pre-wrap; max-width: 340px; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .badge { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
    .badge-regression { background: rgba(248,113,113,0.2); color: #fca5a5; }
    .badge-improvement { background: rgba(74,222,128,0.2); color: #86efac; }
    .badge-unchanged { background: rgba(148,163,184,0.2); color: #cbd5e1; }
    .badge-added { background: rgba(56,189,248,0.2); color: #7dd3fc; }
    .badge-removed { background: rgba(251,191,36,0.2); color: #fde68a; }
    .badge-inconclusive { background: rgba(192,132,252,0.22); color: #e9d5ff; }
    .badge-unscored { background: rgba(148,163,184,0.15); color: #94a3b8; }
    .reason-note { margin-top: 4px; color: #cbd5e1; font-size: 11.5px; }
    .diff-add { background: rgba(34,197,94,0.28); text-decoration: none; padding: 0 2px; border-radius: 2px; }
    .diff-del { background: rgba(239,68,68,0.28); text-decoration: line-through; padding: 0 2px; border-radius: 2px; }
    .rev { font-size: 11px; font-weight: 600; }
    .rev-pass { color: #4ade80; }
    .rev-fail { color: #f87171; }
    .rev-unreviewed { color: #94a3b8; }
    .ci-banner { padding: 10px 14px; border-radius: 8px; margin-bottom: 12px; font-size: 13px; }
    .ci-pass { background: rgba(34,197,94,0.16); border: 1px solid #4ade80; color: #bbf7d0; }
    .ci-fail { background: rgba(239,68,68,0.16); border: 1px solid #f87171; color: #fecaca; }
    .preview-banner { padding: 11px 14px; border-radius: 8px; margin-bottom: 12px; font-size: 13px; background: rgba(56,189,248,0.12); border: 1px solid rgba(56,189,248,0.45); color: #e0f2fe; }
    .missing-banner { padding: 10px 14px; border-radius: 8px; margin-bottom: 12px; font-size: 12.5px; background: rgba(251,191,36,0.12); border: 1px solid rgba(251,191,36,0.4); color: #fef3c7; }
    .hidden { display: none; }
    .foot { margin-top: 16px; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <div class="meta">Generated 100% locally by EvalDiff v0.5.0 · ${escapeHtml(generatedAt)} · Zero Prompt Uploads · Read-Only Analysis</div>
  ${ciBannerHtml}
  ${previewBannerHtml}
  ${missingBannerHtml}
  <div class="kpi-grid">
    <div class="kpi"><div class="kpi-label">Total Cases</div><div class="kpi-val">${s.totalAvailableCases ?? s.totalCases}</div></div>
    <div class="kpi"><div class="kpi-label">Regressions</div><div class="kpi-val neg">${s.totalRegressionsAll ?? s.regressions} (${round(s.regressionRate * 100, 1)}%)</div></div>
    <div class="kpi"><div class="kpi-label">Improvements</div><div class="kpi-val pos">${s.improvements} (${round(s.winRate * 100, 1)}%)</div></div>
    <div class="kpi"><div class="kpi-label">Inconclusive</div><div class="kpi-val">${s.inconclusiveCount ?? s.inconclusive ?? 0}</div></div>
    <div class="kpi"><div class="kpi-label">Removed Cases</div><div class="kpi-val ${(s.removedCount || 0) > 0 ? 'warn' : ''}">${s.removedCount ?? s.removedCases ?? 0}</div></div>
    <div class="kpi"><div class="kpi-label">Avg Score Δ</div><div class="kpi-val ${(s.avgScoreDelta ?? 0) < 0 ? 'neg' : 'pos'}">${s.avgScoreDelta !== null ? (s.avgScoreDelta > 0 ? '+' : '') + s.avgScoreDelta : 'N/A'}</div></div>
    <div class="kpi"><div class="kpi-label">Avg Latency Δ</div><div class="kpi-val">${s.avgLatencyDeltaMs !== null ? (s.avgLatencyDeltaMs > 0 ? '+' : '') + s.avgLatencyDeltaMs + ' ms' : 'N/A'}</div></div>
    <div class="kpi"><div class="kpi-label">Avg Token Δ</div><div class="kpi-val">${s.avgTokenDelta !== null ? (s.avgTokenDelta > 0 ? '+' : '') + s.avgTokenDelta : 'N/A'}</div></div>
  </div>
  <div class="toolbar">
    <button type="button" class="fbtn active" data-filter="all">All (${renderedCases.length})</button>
    <button type="button" class="fbtn" data-filter="regression">Regressions</button>
    <button type="button" class="fbtn" data-filter="inconclusive">Inconclusive</button>
    <button type="button" class="fbtn" data-filter="improvement">Improvements</button>
    <button type="button" class="fbtn" data-filter="removed">Removed</button>
    <button type="button" class="fbtn" data-filter="unchanged">Unchanged</button>
    <input type="search" id="reportSearch" class="fsearch" placeholder="Search Case ID, prompt, or output diff..." />
  </div>
  <table>
    <thead>
      <tr>
        <th>Case ID</th>
        <th>Status</th>
        <th>Score (Δ)</th>
        <th>Latency Δ</th>
        <th>Token Δ</th>
        <th>Human Review</th>
        <th>Prompt</th>
        <th>Output Diff</th>
      </tr>
    </thead>
    <tbody id="reportBody">
      ${rowsHtml}
    </tbody>
  </table>
  <div class="foot">Diffed 100% locally with <a href="https://evaldiff.miaodui.workers.dev/" target="_blank" rel="noopener">EvalDiff</a> (zero prompt uploads).${previewLimit !== null ? ' · <a href="https://evaldiff.miaodui.workers.dev/pro-report-demo.html" target="_blank" rel="noopener">🔍 Preview 120-Row Pro Report</a> · <a href="https://github.com/miaoduitw-creator/evaldiff-workbench" target="_blank" rel="noopener">⭐ Star on GitHub</a>' : ''}</div>
  <script>
    (function () {
      var activeFilter = 'all';
      var query = '';
      var rows = Array.prototype.slice.call(document.querySelectorAll('#reportBody tr.eval-row'));
      function apply() {
        var q = query.trim().toLowerCase();
        rows.forEach(function (tr) {
          var st = tr.getAttribute('data-status') || '';
          var matchFilter = activeFilter === 'all' || st === activeFilter;
          var matchQuery = !q || (tr.textContent || '').toLowerCase().indexOf(q) !== -1;
          tr.classList.toggle('hidden', !(matchFilter && matchQuery));
        });
      }
      Array.prototype.slice.call(document.querySelectorAll('.fbtn')).forEach(function (btn) {
        btn.addEventListener('click', function () {
          Array.prototype.slice.call(document.querySelectorAll('.fbtn')).forEach(function (b) { b.classList.remove('active'); });
          btn.classList.add('active');
          activeFilter = btn.getAttribute('data-filter') || 'all';
          apply();
        });
      });
      var searchEl = document.getElementById('reportSearch');
      if (searchEl) {
        searchEl.addEventListener('input', function (e) {
          query = e.target.value || '';
          apply();
        });
      }
    })();
  </script>
</body>
</html>`;
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates an RFC-4180 compliant CSV Regression Report (Pro feature).
 */
function generateCsvReport(diffResult, reviews = {}) {
  const headers = [
    'id',
    'status',
    'baseline_score',
    'candidate_score',
    'score_delta',
    'baseline_latency_ms',
    'candidate_latency_ms',
    'latency_delta_ms',
    'baseline_tokens',
    'candidate_tokens',
    'token_delta',
    'human_review',
    'prompt',
    'baseline_output',
    'candidate_output'
  ];
  const lines = [headers.join(',')];
  for (const c of diffResult.cases) {
    const row = [
      c.id,
      c.status,
      c.baselineScore,
      c.candidateScore,
      c.scoreDelta,
      c.baselineLatencyMs,
      c.candidateLatencyMs,
      c.latencyDeltaMs,
      c.baselineTokens,
      c.candidateTokens,
      c.tokenDelta,
      reviews[c.id] || 'unreviewed',
      c.prompt,
      c.baselineOutput,
      c.candidateOutput
    ];
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\n');
}

function formatMissingIdsPreview(missingCaseIds, limit = 20) {
  const list = Array.isArray(missingCaseIds) ? missingCaseIds : [];
  if (list.length === 0) {
    return '';
  }
  const shown = list.slice(0, limit).join(', ');
  const rest = list.length - limit;
  return rest > 0
    ? `Missing case IDs (${list.length}): ${shown} ... and ${rest} more`
    : `Missing case IDs (${list.length}): ${shown}`;
}

function evaluateCiGate(diffResult, thresholds = {}) {
  const s = diffResult.summary;
  const maxRegressions = Number.isFinite(Number(thresholds.maxRegressions))
    ? Number(thresholds.maxRegressions)
    : 0;
  const maxScoreDrop = Number.isFinite(Number(thresholds.maxScoreDrop))
    ? Number(thresholds.maxScoreDrop)
    : 0.02;
  const hasMaxRemoved =
    thresholds.maxRemoved !== undefined &&
    thresholds.maxRemoved !== null &&
    thresholds.maxRemoved !== '' &&
    Number.isFinite(Number(thresholds.maxRemoved));
  const maxRemoved = hasMaxRemoved ? Number(thresholds.maxRemoved) : null;

  const totalRegressions = s.totalRegressionsAll ?? s.regressions;
  const totalImprovements = s.improvements + (s.hiddenImprovementsCount || 0);
  const addedCount = Number.isFinite(s.addedCount) ? s.addedCount : (s.addedCases ?? 0);
  const missingCaseIds = Array.isArray(s.missingCaseIds) ? s.missingCaseIds : [];
  const removedCount = Number.isFinite(s.removedCount) ? s.removedCount : missingCaseIds.length;
  const inconclusiveCaseIds = Array.isArray(s.inconclusiveCaseIds) ? s.inconclusiveCaseIds : [];
  const inconclusiveCount = Number.isFinite(s.inconclusiveCount) ? s.inconclusiveCount : inconclusiveCaseIds.length;
  const failures = [];
  const warnings = [];

  if (totalRegressions > maxRegressions) {
    failures.push(`Regressions (${totalRegressions}) exceeded max allowed (${maxRegressions})`);
  }
  if (s.avgScoreDelta !== null && s.avgScoreDelta < -maxScoreDrop) {
    failures.push(`Avg score delta (${s.avgScoreDelta}) dropped beyond -${maxScoreDrop}`);
  }
  if (maxRemoved !== null && removedCount > maxRemoved) {
    failures.push(`removed cases (${removedCount}) exceeded --max-removed (${maxRemoved})`);
  } else if (maxRemoved === null && removedCount > 0) {
    warnings.push(
      `${removedCount} baseline case(s) missing from candidate — pass --max-removed 0 to fail CI on truncated exports`
    );
  }

  const passed = failures.length === 0;
  return {
    passed,
    exitCode: passed ? 0 : 1,
    status: passed ? 'PASS' : 'FAIL',
    summaryLabel: passed
      ? `PASS: ${totalRegressions} regressions <= ${maxRegressions}`
      : `FAIL: ${failures.join('; ')}`,
    regressedCount: totalRegressions,
    improvedCount: totalImprovements,
    addedCount,
    removedCount,
    missingCaseIds,
    missingCaseIdsPreview: formatMissingIdsPreview(missingCaseIds, 20),
    inconclusiveCount,
    inconclusiveCaseIds,
    thresholds: { maxRegressions, maxScoreDrop, maxRemoved },
    metrics: {
      totalAvailableCases: s.totalAvailableCases,
      matchedCases: s.matchedCases,
      regressions: totalRegressions,
      improvements: totalImprovements,
      addedCount,
      inconclusiveCount,
      inconclusiveCaseIds,
      removedCount,
      missingCaseIds,
      avgScoreDelta: s.avgScoreDelta,
      avgLatencyDeltaMs: s.avgLatencyDeltaMs
    },
    failures,
    warnings
  };
}

function generateCiGateWorkflowYaml(options = {}) {
  const baseline = options.baselineFile || 'evals/baseline.jsonl';
  const candidate = options.candidateFile || 'evals/candidate.jsonl';
  const maxReg = options.maxRegressions ?? 0;
  const maxDrop = options.maxScoreDrop ?? 0.02;
  const maxRem = options.maxRemoved ?? 0;
  return [
    'name: EvalDiff CI Regression Gate',
    'on: [pull_request]',
    'jobs:',
    '  eval-regression-gate:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-node@v4',
    '        with:',
    "          node-version: '22'",
    '      - name: Run EvalDiff Regression Gate (Zero Dependencies)',
    '        env:',
    '          EVALDIFF_LICENSE_KEY: ${{ secrets.EVALDIFF_LICENSE_KEY }}',
    '        run: |',
    `          node bin/evaldiff-gate.js "${baseline}" "${candidate}" \\`,
    `            --max-regressions ${maxReg} \\`,
    `            --max-score-drop ${maxDrop} \\`,
    `            --max-removed ${maxRem} \\`,
    '            --pr-comment evaldiff-pr-comment.md \\',
    '            --json-out evaldiff-ci-gate.json \\',
    '            --html-report evaldiff-audit.html',
    '      - name: Upload Offline HTML Audit Report',
    '        if: always()',
    '        uses: actions/upload-artifact@v4',
    '        with:',
    '          name: evaldiff-audit-report',
    '          path: |',
    '            evaldiff-audit.html',
    '            evaldiff-ci-gate.json'
  ].join('\n');
}

function pluralize(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatAvgDelta(val) {
  if (val === null || val === undefined || Number.isNaN(val)) {
    return 'N/A';
  }
  if (val === 0) {
    return '0.00';
  }
  const sign = val > 0 ? '+' : '';
  return Math.abs(val) >= 0.01 ? `${sign}${val.toFixed(2)}` : `${sign}${val}`;
}

/**
 * Generates a concise, privacy-safe Markdown PR Comment summary.
 * Strictly NEVER includes raw prompt/input/output text.
 */
function generatePrCommentMarkdown(diffResult, gate, options = {}) {
  const s = diffResult.summary;
  const maxListedRegressions = options.maxListedRegressions ?? 3;
  const maxListedInconclusive = options.maxListedInconclusive ?? 3;
  const regCount = gate ? gate.metrics.regressions : (s.totalRegressionsAll ?? s.regressions);
  const impCount = gate ? gate.metrics.improvements : (s.improvements + (s.hiddenImprovementsCount || 0));
  const remCount = gate ? gate.removedCount : (s.removedCount ?? s.removedCases ?? 0);
  const incCount = gate ? (gate.inconclusiveCount ?? 0) : (s.inconclusiveCount ?? s.inconclusive ?? 0);
  const missingIds = gate ? (gate.missingCaseIds || []) : (s.missingCaseIds || []);
  const status = gate ? gate.status : (regCount > 0 ? 'FAIL' : 'PASS');
  const avgDeltaStr = formatAvgDelta(s.avgScoreDelta);

  const headlineParts = [
    pluralize(regCount, 'regression', 'regressions'),
    pluralize(remCount, 'missing case', 'missing cases'),
    pluralize(impCount, 'improvement', 'improvements')
  ];
  if (incCount > 0) {
    headlineParts.push(`${incCount} inconclusive`);
  }

  const lines = [
    `**EvalDiff CI Gate [${status}]** — **${headlineParts.join(' · ')}** (avg score delta: ${avgDeltaStr})`,
    ''
  ];

  const regressions = diffResult.cases
    .filter((c) => c.status === 'regression')
    .sort((a, b) => (a.scoreDelta ?? 0) - (b.scoreDelta ?? 0) || a.id.localeCompare(b.id, undefined, { numeric: true }));

  if (regressions.length > 0) {
    const listed = regressions.slice(0, maxListedRegressions);
    listed.forEach((c, idx) => {
      const label = idx === 0 ? 'Top regression' : 'Regression';
      const baseS = c.baselineScore !== null ? c.baselineScore : '—';
      const candS = c.candidateScore !== null ? c.candidateScore : '—';
      const deltaS = c.scoreDelta !== null ? `${c.scoreDelta > 0 ? '+' : ''}${c.scoreDelta}` : 'N/A';
      const reasonText = c.candidateReason || c.baselineReason || null;
      const reasonPart = reasonText ? ` — "${reasonText}"` : '';
      lines.push(`- **${label}:** \`${c.id}\` (\`${baseS} → ${candS}\`, \`${deltaS}\`)${reasonPart}`);
    });
    const extraReg = Math.max(0, regCount - listed.length);
    if (extraReg > 0) {
      lines.push(`- _+${pluralize(extraReg, 'more regression', 'more regressions')} omitted for brevity_`);
    }
  }

  if (incCount > 0) {
    const inconclusives = diffResult.cases
      .filter((c) => c.status === 'inconclusive')
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    const listedInc = inconclusives.slice(0, maxListedInconclusive);
    listedInc.forEach((c) => {
      const reasonText = c.candidateReason || c.baselineReason || null;
      const reasonPart = reasonText ? ` — "${reasonText}"` : '';
      lines.push(`- **Inconclusive:** \`${c.id}\`${reasonPart}`);
    });
    const extraInc = Math.max(0, incCount - listedInc.length);
    if (extraInc > 0) {
      lines.push(`- _+${extraInc} more inconclusive omitted for brevity_`);
    }
  }

  if (remCount > 0) {
    const shown = missingIds.slice(0, 20).map((id) => `\`${id}\``).join(', ');
    const rest = missingIds.length - 20;
    const suffix = rest > 0 ? ` ... and ${rest} more` : '';
    lines.push(`- **Missing case IDs (${remCount}):** ${shown}${suffix}`);
  }

  if (gate && !gate.passed && Array.isArray(gate.failures) && gate.failures.length > 0) {
    lines.push(`- **Gate check failed:** ${gate.failures.join('; ')}`);
  }

  lines.push('');
  lines.push('Full input/output diff stays local or inside access-controlled CI artifacts via `--html-report`.');
  lines.push('');
  lines.push('_Diffed 100% locally with [EvalDiff](https://evaldiff.miaodui.workers.dev/)_');

  return lines.join('\n');
}

function generateMarkdownPrBadge(diffResult) {
  const s = diffResult.summary;
  const regPct = round((s.regressionRate || 0) * 100, 1);
  const winPct = round((s.winRate || 0) * 100, 1);
  const scoreStr = s.avgScoreDelta !== null ? `${s.avgScoreDelta > 0 ? '+' : ''}${s.avgScoreDelta}` : 'N/A';
  const latStr = s.avgLatencyDeltaMs !== null ? `${s.avgLatencyDeltaMs > 0 ? '+' : ''}${s.avgLatencyDeltaMs} ms` : 'N/A';
  const scopeNote = s.freeTierCapped
    ? `${s.totalCases} of ${s.totalAvailableCases} cases (Free tier)`
    : `${s.totalCases} cases`;
  const removedNote = (s.removedCount || 0) > 0 ? ` | **Removed**: ${s.removedCount}` : '';
  return [
    '### EvalDiff Local Regression Check',
    `- **Files**: \`${s.baselineFile}\` → \`${s.candidateFile}\``,
    `- **Scope**: ${scopeNote} | **Regressions**: ${s.regressions} (${regPct}%) | **Improvements**: ${s.improvements} (${winPct}%)${removedNote}`,
    `- **Avg Score Δ**: \`${scoreStr}\` | **Avg Latency Δ**: \`${latStr}\``,
    '',
    '_Diffed 100% locally with [EvalDiff](https://evaldiff.miaodui.workers.dev/) (zero prompt uploads)_'
  ].join('\n');
}

function isValidProLicense(licenseKey) {
  if (!licenseKey || typeof licenseKey !== 'string') {
    return false;
  }
  return /^(EVALDIFF-PRO|EVD-SOLO|EVD-TEAM)-[A-Z0-9]{4}-[A-Z0-9]{4}/i.test(licenseKey.trim());
}

module.exports = {
  FREE_ROW_LIMIT,
  DEFAULTS,
  CLI_HTML_PREVIEW_UPGRADE_NOTICE,
  round,
  escapeHtml,
  extractReason,
  isInconclusiveRaw,
  normalizeRecord,
  streamParseJsonl,
  computeWordDiff,
  compareEvalFiles,
  queryDiffCases,
  formatMissingIdsPreview,
  evaluateCiGate,
  generateCiGateWorkflowYaml,
  generateHtmlReport,
  generateCsvReport,
  generatePrCommentMarkdown,
  generateMarkdownPrBadge,
  isValidProLicense
};
