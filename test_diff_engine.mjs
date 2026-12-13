import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  FREE_ROW_LIMIT,
  DEFAULTS,
  streamParseJsonl,
  compareEvalFiles,
  queryDiffCases,
  generateHtmlReport,
  generateCsvReport,
  isValidProLicense
} = require('./src/diffEngine.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASELINE_PATH = path.join(__dirname, 'examples', 'baseline.jsonl');
const CANDIDATE_PATH = path.join(__dirname, 'examples', 'candidate.jsonl');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('1. Streaming parse tolerates blank & malformed JSONL lines without crashing', async () => {
  const base = await streamParseJsonl(BASELINE_PATH);
  assert.equal(base.validCount, 10);
  assert.equal(base.blankLines, 1);
  assert.equal(base.malformedCount, 2);
  assert.deepEqual(
    base.malformedLines.map((m) => m.lineNumber),
    [5, 11]
  );
  assert.equal(base.truncated, false);

  const cand = await streamParseJsonl(CANDIDATE_PATH);
  assert.equal(cand.validCount, 10);
  assert.equal(cand.malformedCount, 1);
  assert.equal(cand.malformedLines[0].lineNumber, 6);

  const case007 = base.records.find((r) => r.id === 'case-007');
  assert.ok(case007);
  assert.equal(case007.score, 1);
  assert.equal(case007.latencyMs, 300);
  assert.equal(case007.tokens, 110);
});

test('2. Strictly Read-Only guarantee: source JSONL files are never modified', async () => {
  const baseBefore = sha256File(BASELINE_PATH);
  const candBefore = sha256File(CANDIDATE_PATH);

  await compareEvalFiles(BASELINE_PATH, CANDIDATE_PATH);

  assert.equal(sha256File(BASELINE_PATH), baseBefore);
  assert.equal(sha256File(CANDIDATE_PATH), candBefore);
});

test('3. Regression detection & aggregate summary math are 100% accurate', async () => {
  const diff = await compareEvalFiles(BASELINE_PATH, CANDIDATE_PATH);
  const s = diff.summary;

  assert.equal(s.totalCases, 11);
  assert.equal(s.matchedCases, 9);
  assert.equal(s.scoredMatched, 8);
  assert.equal(s.improvements, 3);
  assert.equal(s.regressions, 3);
  assert.equal(s.unchanged, 2);
  assert.equal(s.unscored, 1);
  assert.equal(s.addedCases, 1);
  assert.equal(s.removedCases, 1);

  assert.equal(s.winRate, 0.375);
  assert.equal(s.regressionRate, 0.375);
  assert.equal(s.netWinRate, 0);
  assert.equal(s.avgBaselineScore, 0.8563);
  assert.equal(s.avgCandidateScore, 0.7375);
  assert.equal(s.avgScoreDelta, -0.1188);
  assert.equal(s.avgLatencyDeltaMs, -23.33);
  assert.equal(s.avgTokenDelta, -1.11);
  assert.equal(s.baselineMalformedCount, 2);
  assert.equal(s.candidateMalformedCount, 1);

  const regIds = diff.cases.filter((c) => c.status === 'regression').map((c) => c.id);
  assert.deepEqual(regIds, ['case-002', 'case-003', 'case-008']);
});

test('4. Pagination, regression filtering, search & human Pass/Fail review work in Extension Host', async () => {
  const diff = await compareEvalFiles(BASELINE_PATH, CANDIDATE_PATH);
  const reviews = { 'case-002': 'fail', 'case-001': 'pass' };

  const regPage = queryDiffCases(diff, { status: 'regression', sortBy: 'regressionFirst', pageSize: 2, page: 1, reviews });
  assert.equal(regPage.totalFiltered, 3);
  assert.equal(regPage.totalPages, 2);
  assert.equal(regPage.items.length, 2);
  assert.deepEqual(regPage.items.map((i) => i.id), ['case-003', 'case-002']);
  assert.equal(regPage.items[1].reviewStatus, 'fail');

  const sqlSearch = queryDiffCases(diff, { search: 'SELECT COUNT', pageSize: 50, page: 1 });
  assert.equal(sqlSearch.totalFiltered, 1);
  assert.equal(sqlSearch.items[0].id, 'case-002');

  const failedOnly = queryDiffCases(diff, { reviewStatus: 'fail', reviews });
  assert.equal(failedOnly.totalFiltered, 1);
  assert.equal(failedOnly.items[0].id, 'case-002');
});

test('5. Free tier cap limits cases cleanly while reporting total available cases', async () => {
  assert.equal(FREE_ROW_LIMIT, 20);
  assert.equal(DEFAULTS.freeDiffRowLimit, 20);
  const diff = await compareEvalFiles(BASELINE_PATH, CANDIDATE_PATH, { maxCases: 5 });
  assert.equal(diff.summary.freeTierCapped, true);
  assert.equal(diff.summary.totalCases, 5);
  assert.equal(diff.summary.totalAvailableCases, 11);
  assert.equal(diff.summary.hiddenCasesCount, 6);
  assert.equal(diff.summary.hiddenRemovedCount, 1);
  assert.equal(diff.cases.length, 5);
});

test('6. Anti-OOM circuit breakers (memory cap, file size cap & field truncation) protect Extension Host', async () => {
  const tmpFile = path.join(os.tmpdir(), `evaldiff_oom_test_${Date.now()}.jsonl`);
  try {
    const bigPayload = 'A'.repeat(12000);
    const lines = [];
    for (let i = 0; i < 60; i += 1) {
      lines.push(JSON.stringify({ id: `big-${i}`, prompt: bigPayload, output: bigPayload, score: 0.5 }));
    }
    fs.writeFileSync(tmpFile, lines.join('\n'), 'utf8');

    const parsed = await streamParseJsonl(tmpFile, {
      maxBufferedBytes: 40_000,
      maxFieldChars: 500
    });
    assert.equal(parsed.truncated, true);
    assert.equal(parsed.truncationReason, 'MEMORY_LIMIT');
    assert.ok(parsed.validCount > 0 && parsed.validCount < 60);
    assert.equal(parsed.records[0].fieldTruncated, true);
    assert.ok(parsed.records[0].prompt.includes('[truncated'));

    await assert.rejects(
      () => streamParseJsonl(tmpFile, { maxFileSizeMB: 0.01 }),
      (err) => err && err.code === 'FILE_TOO_LARGE'
    );
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
});

test('7. HTML & CSV report exporters sanitize XSS payloads and validate Pro license format', async () => {
  const diff = await compareEvalFiles(BASELINE_PATH, CANDIDATE_PATH);
  const html = generateHtmlReport(diff, { 'case-002': 'fail' });

  assert.ok(!html.includes('<script>alert("xss")</script>'), 'Raw <script> tag must never appear in HTML report');
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('case-003'));
  assert.ok(html.includes('REGRESSION'));

  const csv = generateCsvReport(diff, { 'case-002': 'fail' });
  const csvLines = csv.split('\n');
  assert.equal(csvLines[0].startsWith('id,status,baseline_score'), true);
  assert.ok(csv.includes('case-002,regression,1,0.5,-0.5'));

  assert.equal(isValidProLicense('EVALDIFF-PRO-AB12-CD34'), true);
  assert.equal(isValidProLicense('invalid-key'), false);
});
