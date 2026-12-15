import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const {
  POLAR_ORG_ID,
  POLAR_SOLO_CHECKOUT,
  POLAR_TEAM_CHECKOUT,
  POLAR_ACTIVATE_URL,
  POLAR_VALIDATE_URL,
  POLAR_API_VERSION,
  LICENSE_STATE_KEY,
  APPSUMO_ED25519_PUBLIC_KEY_SPKI_B64,
  APPSUMO_TIER_LABEL,
  verifyOfflineSignedKey,
  getCachedLicenseStatus,
  activateLicenseKey,
  validateLicenseKey,
  deactivateLocalLicense,
  maskLicenseKey,
  isCliProLicensed
} = require('./src/licenseManager.js');
const {
  FREE_ROW_LIMIT,
  DEFAULTS,
  CLI_HTML_PREVIEW_UPGRADE_NOTICE,
  compareEvalFiles,
  evaluateCiGate,
  generateCiGateWorkflowYaml,
  generateHtmlReport,
  generateMarkdownPrBadge
} = require('./src/diffEngine.js');

function createMockStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    get(key, defaultValue) {
      return store.has(key) ? store.get(key) : defaultValue;
    },
    async update(key, value) {
      if (value === undefined) {
        store.delete(key);
      } else {
        store.set(key, value);
      }
    }
  };
}

function createMockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null });
    return handler(url, init);
  };
  fn.calls = calls;
  return fn;
}

test('1. Valid Solo Pro activation sends exact Polar org payload and caches in globalState', async () => {
  const storage = createMockStorage();
  const futureExp = '2027-11-29T00:00:00.000Z';
  const nowMs = Date.parse('2026-12-05T12:00:00.000Z');

  assert.match(POLAR_SOLO_CHECKOUT, /^https:\/\/buy\.polar\.sh\/polar_cl_/);
  assert.match(POLAR_TEAM_CHECKOUT, /^https:\/\/buy\.polar\.sh\/polar_cl_/);

  const mockFetch = createMockFetch(async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        id: 'act_solo_001',
        license_key: {
          status: 'granted',
          expires_at: futureExp,
          benefit_id: 'solo-benefit-id'
        }
      };
    }
  }));

  const res = await activateLicenseKey('  EVD-SOLO-ABCD-1234  ', {
    fetchImpl: mockFetch,
    storage,
    deviceLabel: 'Test-Workstation',
    nowMs
  });

  assert.equal(res.ok, true);
  assert.equal(mockFetch.calls.length, 1);
  assert.equal(mockFetch.calls[0].url, POLAR_ACTIVATE_URL);
  assert.equal(mockFetch.calls[0].init.headers['Polar-Version'], '2026-10');
  assert.equal(POLAR_API_VERSION, '2026-10');
  assert.deepEqual(mockFetch.calls[0].body, {
    key: 'EVD-SOLO-ABCD-1234',
    organization_id: POLAR_ORG_ID,
    label: 'Test-Workstation'
  });

  assert.equal(res.record.activationId, 'act_solo_001');
  assert.equal(res.record.tier, 'Solo Pro');
  assert.equal(res.record.expiresAt, futureExp);

  const status = getCachedLicenseStatus(storage, nowMs);
  assert.equal(status.isPro, true);
  assert.equal(status.tier, 'Solo Pro');
  assert.equal(status.expired, false);
  assert.equal(maskLicenseKey(res.record.key), 'EVD-SOLO-****1234');
});

test('2. Team Pro detection works via EVD-TEAM- prefix and Team Benefit IDs', async () => {
  const storageA = createMockStorage();
  const mockFetchTeamPrefix = createMockFetch(async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        id: 'act_team_001',
        license_key: { status: 'granted', expires_at: null, benefit_id: 'other-id' }
      };
    }
  }));
  const resA = await activateLicenseKey('EVD-TEAM-9999-AAAA', {
    fetchImpl: mockFetchTeamPrefix,
    storage: storageA
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.record.tier, 'Team Pro');

  const storageB = createMockStorage();
  const mockFetchBenefitId = createMockFetch(async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        id: 'act_team_002',
        license_key: {
          status: 'granted',
          expires_at: null,
          benefit_id: '5061c5b9-92a6-4718-aef9-faf35ba4915d'
        }
      };
    }
  }));
  const resB = await activateLicenseKey('CUSTOM-KEY-1234', {
    fetchImpl: mockFetchBenefitId,
    storage: storageB
  });
  assert.equal(resB.ok, true);
  assert.equal(resB.record.tier, 'Team Pro');

  const storageC = createMockStorage();
  const mockFetchBenefitId2 = createMockFetch(async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        id: 'act_team_003',
        license_key: {
          status: 'granted',
          expires_at: null,
          benefit_id: '712ae82b-be30-4d46-aee0-b7cb6e33cba4'
        }
      };
    }
  }));
  const resC = await activateLicenseKey('CUSTOM-KEY-5678', {
    fetchImpl: mockFetchBenefitId2,
    storage: storageC
  });
  assert.equal(resC.ok, true);
  assert.equal(resC.record.tier, 'Team Pro');
});

test('3. Invalid or revoked license keys are cleanly rejected without modifying globalState', async () => {
  const storage = createMockStorage();

  const emptyRes = await activateLicenseKey('   ', { storage });
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.error, /empty/i);

  const mock404 = createMockFetch(async () => ({
    ok: false,
    status: 404,
    async json() {
      return { detail: 'License key not found.' };
    }
  }));
  const res404 = await activateLicenseKey('EVD-FAKE-0000-0000', {
    fetchImpl: mock404,
    storage
  });
  assert.equal(res404.ok, false);
  assert.equal(res404.statusCode, 404);
  assert.equal(getCachedLicenseStatus(storage).isPro, false);

  const mockRevoked = createMockFetch(async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        id: 'act_revoked',
        license_key: { status: 'revoked', expires_at: null }
      };
    }
  }));
  const resRevoked = await activateLicenseKey('EVD-SOLO-REVK-0000', {
    fetchImpl: mockRevoked,
    storage
  });
  assert.equal(resRevoked.ok, false);
  assert.match(resRevoked.error, /revoked/i);
  assert.equal(getCachedLicenseStatus(storage).isPro, false);
});

test('4. Offline cache expiration, explicit online re-validation & local deactivation', async () => {
  const storage = createMockStorage({
    [LICENSE_STATE_KEY]: {
      key: 'EVD-SOLO-CACH-9999',
      activationId: 'act_cache_1',
      tier: 'Solo Pro',
      status: 'granted',
      expiresAt: '2026-12-01T00:00:00.000Z',
      validatedAt: '2026-11-29T00:00:00.000Z'
    }
  });

  const before = getCachedLicenseStatus(storage, Date.parse('2026-11-30T12:00:00.000Z'));
  assert.equal(before.isPro, true);
  assert.equal(before.expired, false);

  const after = getCachedLicenseStatus(storage, Date.parse('2026-12-02T00:00:00.000Z'));
  assert.equal(after.isPro, false);
  assert.equal(after.expired, true);
  assert.equal(after.tier, 'Free');

  const mockValidate = createMockFetch(async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        status: 'granted',
        expires_at: '2027-12-01T00:00:00.000Z',
        benefit_id: 'solo-benefit'
      };
    }
  }));
  const valRes = await validateLicenseKey(storage, {
    fetchImpl: mockValidate,
    nowMs: Date.parse('2026-12-02T00:00:00.000Z')
  });
  assert.equal(valRes.ok, true);
  assert.equal(mockValidate.calls[0].url, POLAR_VALIDATE_URL);
  assert.equal(mockValidate.calls[0].init.headers['Polar-Version'], '2026-10');
  assert.equal(mockValidate.calls[0].body.activation_id, 'act_cache_1');
  assert.equal(getCachedLicenseStatus(storage, Date.parse('2026-12-02T00:00:00.000Z')).isPro, true);

  await deactivateLocalLicense(storage);
  const cleared = getCachedLicenseStatus(storage);
  assert.equal(cleared.isPro, false);
  assert.equal(cleared.record, null);
});

test('5. v0.5.0 Free 20-row cutpoint accurately reports hidden regressions/inconclusive/removed vs Pro unlimited + HTML audit report', async () => {
  assert.equal(FREE_ROW_LIMIT, 20);
  assert.equal(DEFAULTS.freeDiffRowLimit, 20);

  const demoBase = path.join(__dirname, 'samples', 'demo_65_baseline.jsonl');
  const demoCand = path.join(__dirname, 'samples', 'demo_65_candidate.jsonl');

  // Pro mode baseline count first so we verify exact hidden math
  const proDiff = await compareEvalFiles(demoBase, demoCand, { maxCases: Infinity });
  assert.equal(proDiff.summary.freeTierCapped, false);
  assert.equal(proDiff.summary.totalCases, 65);
  assert.equal(proDiff.summary.hiddenRegressionsCount, 0);

  // Free mode: 20-row cutpoint on 65-row built-in demo
  const freeDiff = await compareEvalFiles(demoBase, demoCand, { maxCases: FREE_ROW_LIMIT });
  assert.equal(freeDiff.summary.freeTierCapped, true);
  assert.equal(freeDiff.summary.totalCases, 20);
  assert.equal(freeDiff.summary.totalAvailableCases, 65);
  assert.equal(freeDiff.summary.hiddenCasesCount, 45);
  assert.ok(freeDiff.summary.hiddenRegressionsCount > 0, 'Demo must expose hidden regressions below row 20');
  assert.equal(freeDiff.summary.totalRegressionsAll, freeDiff.summary.regressions + freeDiff.summary.hiddenRegressionsCount);
  assert.equal(proDiff.summary.regressions, freeDiff.summary.totalRegressionsAll);
  assert.equal(typeof freeDiff.summary.hiddenInconclusiveCount, 'number');
  assert.equal(typeof freeDiff.summary.hiddenRemovedCount, 'number');

  const badge = generateMarkdownPrBadge(freeDiff);
  assert.ok(badge.includes('EvalDiff Local Regression Check'));
  assert.ok(badge.includes('20 of 65 cases'));
  assert.ok(
    badge.includes('_Diffed 100% locally with [EvalDiff](https://evaldiff.miaodui.workers.dev/) (zero prompt uploads)_'),
    'PR comment micro-signature must be included'
  );

  const gateFail = evaluateCiGate(proDiff, { maxRegressions: 2, maxScoreDrop: 0.01 });
  assert.equal(gateFail.passed, false);
  assert.equal(gateFail.exitCode, 1);
  assert.equal(gateFail.status, 'FAIL');

  const html = generateHtmlReport(proDiff, { 'demo-003': 'fail' }, { ciGate: gateFail });
  assert.ok(html.includes('CI Regression Gate: FAIL'));
  assert.ok(html.includes('demo-065'));
  assert.ok(!html.includes('<script>alert('));
});

test('6. Zero-dependency CI Regression Gate CLI & GitHub Actions YAML generator', async () => {
  const demoBase = path.join(__dirname, 'samples', 'demo_65_baseline.jsonl');
  const demoCand = path.join(__dirname, 'samples', 'demo_65_candidate.jsonl');
  const gateCli = path.join(__dirname, 'bin', 'evaldiff-gate.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_ci_gate_'));
  const jsonOut = path.join(tmpDir, 'gate.json');
  const htmlOut = path.join(tmpDir, 'audit.html');

  try {
    // Expect exit code 1 when regressions exceed threshold
    let exitCode = 0;
    try {
      execFileSync(process.execPath, [
        gateCli,
        demoBase,
        demoCand,
        '--max-regressions', '1',
        '--max-score-drop', '0.01',
        '--json-out', jsonOut,
        '--html-out', htmlOut
      ], { encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      exitCode = err.status;
    }
    assert.equal(exitCode, 1);
    const gateReport = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
    assert.equal(gateReport.passed, false);
    assert.equal(gateReport.status, 'FAIL');
    assert.ok(fs.readFileSync(htmlOut, 'utf8').includes('CI Regression Gate: FAIL'));

    // Expect exit code 0 when thresholds are generous (--json mode)
    const passStdout = execFileSync(process.execPath, [
      gateCli,
      demoBase,
      demoCand,
      '--max-regressions', '20',
      '--max-score-drop', '0.5',
      '--json'
    ], { encoding: 'utf8' });
    const passReport = JSON.parse(passStdout);
    assert.equal(passReport.passed, true);
    assert.equal(passReport.exitCode, 0);

    const yaml = generateCiGateWorkflowYaml({ maxRegressions: 0, maxScoreDrop: 0.02, maxRemoved: 0 });
    assert.ok(yaml.includes('node bin/evaldiff-gate.js'));
    assert.ok(yaml.includes('--max-regressions 0'));
    assert.ok(yaml.includes('--max-removed 0'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('7. v0.3.1 Amit scenario: --max-removed 0 catches truncated export (exit 1) & prints missing case IDs', async () => {
  const gateCli = path.join(__dirname, 'bin', 'evaldiff-gate.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_amit_'));
  const baseFile = path.join(tmpDir, 'baseline.jsonl');
  const candFile = path.join(tmpDir, 'candidate.jsonl');

  try {
    // Reproduce Amit Timalsina's exact test: 2 baseline rows (score=1), 1 deleted in candidate
    fs.writeFileSync(
      baseFile,
      [
        JSON.stringify({ id: 'clip-001', prompt: 'Summarize clip 1', output: 'Summary 1', score: 1, latency_ms: 320 }),
        JSON.stringify({ id: 'clip-002', prompt: 'Summarize clip 2', output: 'Summary 2', score: 1, latency_ms: 340 })
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      candFile,
      JSON.stringify({ id: 'clip-001', prompt: 'Summarize clip 1', output: 'Summary 1', score: 1, latency_ms: 320 }) + '\n',
      'utf8'
    );

    // 7a. With --max-removed 0 -> MUST exit 1 and print Missing case IDs (1): clip-002
    let failExit = 0;
    let failStdout = '';
    try {
      execFileSync(process.execPath, [gateCli, baseFile, candFile, '--max-removed', '0'], {
        encoding: 'utf8',
        stdio: 'pipe'
      });
    } catch (err) {
      failExit = err.status;
      failStdout = err.stdout || '';
    }
    assert.equal(failExit, 1);
    assert.ok(failStdout.includes('EvalDiff CI Regression Gate [FAIL]'));
    assert.ok(failStdout.includes('Missing case IDs (1): clip-002'));
    assert.ok(failStdout.includes('FAIL: removed cases (1) exceeded --max-removed (0)'));

    // 7b. With --max-removed 0 --json -> exit 1 with full removedCount & missingCaseIds
    let jsonExit = 0;
    let jsonStdout = '';
    try {
      execFileSync(process.execPath, [gateCli, baseFile, candFile, '--max-removed', '0', '--json'], {
        encoding: 'utf8',
        stdio: 'pipe'
      });
    } catch (err) {
      jsonExit = err.status;
      jsonStdout = err.stdout || '';
    }
    assert.equal(jsonExit, 1);
    const parsedJson = JSON.parse(jsonStdout);
    assert.equal(parsedJson.passed, false);
    assert.equal(parsedJson.removedCount, 1);
    assert.deepEqual(parsedJson.missingCaseIds, ['clip-002']);

    // 7c. Without --max-removed -> backward compatible exit 0, still warns + lists Missing case IDs + hints --max-removed 0
    const warnStdout = execFileSync(process.execPath, [gateCli, baseFile, candFile], {
      encoding: 'utf8'
    });
    assert.ok(warnStdout.includes('EvalDiff CI Regression Gate [PASS]'));
    assert.ok(warnStdout.includes('Missing case IDs (1): clip-002'));
    assert.ok(warnStdout.includes('--max-removed 0'));

    // 7d. >20 missing case IDs truncates cleanly in human output ("... and 5 more") while full array stays in --json
    const manyBase = path.join(tmpDir, 'many_base.jsonl');
    const manyCand = path.join(tmpDir, 'many_cand.jsonl');
    const manyRows = [];
    for (let i = 1; i <= 26; i += 1) {
      manyRows.push(JSON.stringify({ id: `item-${String(i).padStart(2, '0')}`, prompt: 'p', output: 'o', score: 1 }));
    }
    fs.writeFileSync(manyBase, manyRows.join('\n') + '\n', 'utf8');
    fs.writeFileSync(manyCand, manyRows[0] + '\n', 'utf8');
    let manyOut = '';
    try {
      execFileSync(process.execPath, [gateCli, manyBase, manyCand, '--max-removed', '0'], {
        encoding: 'utf8',
        stdio: 'pipe'
      });
    } catch (err) {
      manyOut = err.stdout || '';
    }
    assert.ok(manyOut.includes('Missing case IDs (25):'));
    assert.ok(manyOut.includes('... and 5 more'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('8. v0.3.1 Langfuse JSONL export field auto-detection (datasetItemId/traceId/value/durationMs/scores[])', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_langfuse_'));
  const baseFile = path.join(tmpDir, 'lf_base.jsonl');
  const candFile = path.join(tmpDir, 'lf_cand.jsonl');

  try {
    fs.writeFileSync(
      baseFile,
      [
        JSON.stringify({
          datasetItemId: 'lf-item-001',
          input: 'What is the refund window?',
          output: '30 days.',
          expectedOutput: '30 days',
          value: 1.0,
          durationMs: 420,
          usage: { input: 30, output: 12, total: 42 }
        }),
        JSON.stringify({
          traceId: 'lf-trace-002',
          input: 'Translate hello to Spanish',
          output: 'Hola',
          scores: [{ name: 'accuracy', value: 1.0 }],
          latency: 280
        })
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      candFile,
      [
        JSON.stringify({
          datasetItemId: 'lf-item-001',
          input: 'What is the refund window?',
          output: '7 days.',
          value: 0.25,
          durationMs: 510,
          usage: { input: 30, output: 15, total: 45 }
        })
      ].join('\n') + '\n',
      'utf8'
    );

    const diff = await compareEvalFiles(baseFile, candFile);
    assert.equal(diff.summary.matchedCases, 1);
    assert.equal(diff.summary.regressions, 1);
    assert.equal(diff.summary.removedCount, 1);
    assert.deepEqual(diff.summary.missingCaseIds, ['lf-trace-002']);

    const c1 = diff.cases.find((c) => c.id === 'lf-item-001');
    assert.ok(c1);
    assert.equal(c1.baselineScore, 1);
    assert.equal(c1.candidateScore, 0.25);
    assert.equal(c1.scoreDelta, -0.75);
    assert.equal(c1.latencyDeltaMs, 90);
    assert.equal(c1.tokenDelta, 3);
    assert.equal(c1.expected, '30 days');

    const c2 = diff.cases.find((c) => c.id === 'lf-trace-002');
    assert.ok(c2);
    assert.equal(c2.status, 'removed');
    assert.equal(c2.baselineScore, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('9. v0.4.0 CLI --html-report generates 10-case Free preview vs unlimited interactive Pro HTML audit report', async () => {
  const demoBase = path.join(__dirname, 'samples', 'demo_65_baseline.jsonl');
  const demoCand = path.join(__dirname, 'samples', 'demo_65_candidate.jsonl');
  const gateCli = path.join(__dirname, 'bin', 'evaldiff-gate.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_html_tier_'));
  const freeHtmlPath = path.join(tmpDir, 'free-preview.html');
  const proHtmlPath = path.join(tmpDir, 'pro-full.html');

  try {
    assert.equal(isCliProLicensed({}, { cacheFilePath: path.join(tmpDir, 'none.json') }).isPro, false);
    assert.equal(isCliProLicensed({ EVALDIFF_LICENSE_KEY: 'EVD-SOLO-AB12-CD34' }).isPro, true);
    assert.equal(isCliProLicensed({ EVALDIFF_LICENSE_KEY: 'EVD-TEAM-9999-ZZZZ' }).tier, 'Team Pro');

    // 9a. Free mode (--html-report without EVALDIFF_LICENSE_KEY) -> 10-case preview + $9 First-10 notice
    const freeEnv = { ...process.env };
    delete freeEnv.EVALDIFF_LICENSE_KEY;
    const freeOut = execFileSync(
      process.execPath,
      [gateCli, demoBase, demoCand, '--max-regressions', '20', '--max-score-drop', '0.5', '--html-report', freeHtmlPath],
      { encoding: 'utf8', env: freeEnv }
    );
    assert.ok(freeOut.includes(CLI_HTML_PREVIEW_UPGRADE_NOTICE));
    assert.ok(freeOut.includes('$9 First-10 Founding Price'));
    assert.ok(freeOut.includes('https://evaldiff.miaodui.workers.dev/pro-report-demo.html'));

    const freeHtml = fs.readFileSync(freeHtmlPath, 'utf8');
    const freeRowCount = (freeHtml.match(/class="eval-row /g) || []).length;
    assert.equal(freeRowCount, 10, `Free HTML preview should have exactly 10 rows, got ${freeRowCount}`);
    assert.ok(freeHtml.includes('Free CI Preview (10 of 65 cases shown'));
    assert.ok(freeHtml.includes('$9 First-10 Founding Price'));
    assert.ok(freeHtml.includes('https://evaldiff.miaodui.workers.dev/pro-report-demo.html'));
    assert.ok(freeHtml.includes('Preview 120-Row Pro Report'));

    // 9b. Pro mode (--html-report with EVALDIFF_LICENSE_KEY) -> all 65 rows + interactive controls + no preview cap banner
    const proEnv = { ...process.env, EVALDIFF_LICENSE_KEY: 'EVD-SOLO-AB12-CD34' };
    const proOut = execFileSync(
      process.execPath,
      [gateCli, demoBase, demoCand, '--max-regressions', '20', '--max-score-drop', '0.5', '--html-report', proHtmlPath],
      { encoding: 'utf8', env: proEnv }
    );
    assert.ok(proOut.includes('HTML Audit Report (Solo Pro, 65 cases)'));
    assert.ok(!proOut.includes('Preview limited to 10 cases'));

    const proHtml = fs.readFileSync(proHtmlPath, 'utf8');
    const proRowCount = (proHtml.match(/class="eval-row /g) || []).length;
    assert.equal(proRowCount, 65, `Pro HTML report should include all 65 rows, got ${proRowCount}`);
    assert.ok(!proHtml.includes('Free CI Preview'));
    assert.ok(proHtml.includes('id="reportSearch"'));
    assert.ok(proHtml.includes('demo-065'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('10. v0.4.1 Amit mixed scenario: --pr-comment exposes flat-average regression, extracts Langfuse comment, zero prompt/output leak', async () => {
  const gateCli = path.join(__dirname, 'bin', 'evaldiff-gate.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_pr_comment_'));
  const baseFile = path.join(tmpDir, 'baseline.jsonl');
  const candFile = path.join(tmpDir, 'candidate.jsonl');
  const prFile = path.join(tmpDir, 'pr-comment.md');

  try {
    // Exact Amit mixed test:
    // baseline: clip-001 (1), clip-002 (1), clip-003 (0)
    // candidate: clip-001 (0, Langfuse scores[].comment), clip-002 deleted, clip-003 (1) -> avg score delta = 0.00!
    fs.writeFileSync(
      baseFile,
      [
        JSON.stringify({ id: 'clip-001', input: 'CONFIDENTIAL_RAW_INPUT_001', output: 'CONFIDENTIAL_BASE_OUT_001', score: 1 }),
        JSON.stringify({ id: 'clip-002', input: 'CONFIDENTIAL_RAW_INPUT_002', output: 'CONFIDENTIAL_BASE_OUT_002', score: 1 }),
        JSON.stringify({ id: 'clip-003', input: 'CONFIDENTIAL_RAW_INPUT_003', output: 'CONFIDENTIAL_BASE_OUT_003', score: 0 })
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      candFile,
      [
        JSON.stringify({
          id: 'clip-001',
          input: 'CONFIDENTIAL_RAW_INPUT_001',
          output: 'CONFIDENTIAL_CAND_OUT_001',
          scores: [{ name: 'hook_quality', value: 0, comment: "the 30s rule dropped a hook i'd post at 27s." }]
        }),
        JSON.stringify({
          id: 'clip-003',
          input: 'CONFIDENTIAL_RAW_INPUT_003',
          output: 'CONFIDENTIAL_CAND_OUT_003',
          score: 1
        })
      ].join('\n') + '\n',
      'utf8'
    );

    // 10a. Write --pr-comment <file.md> with --max-removed 0 (expect exit 1)
    let fileExit = 0;
    try {
      execFileSync(process.execPath, [gateCli, baseFile, candFile, '--max-removed', '0', '--pr-comment', prFile], {
        encoding: 'utf8',
        stdio: 'pipe'
      });
    } catch (err) {
      fileExit = err.status;
    }
    assert.equal(fileExit, 1);

    const md = fs.readFileSync(prFile, 'utf8');
    assert.ok(md.includes('**EvalDiff CI Gate [FAIL]** — **1 regression · 1 missing case · 1 improvement** (avg score delta: 0.00)'));
    assert.ok(md.includes('`clip-001`'));
    assert.ok(md.includes("the 30s rule dropped a hook i'd post at 27s."));
    assert.ok(md.includes('`clip-002`'));
    assert.ok(md.includes('Full input/output diff stays local or inside access-controlled CI artifacts via `--html-report`.'));
    assert.ok(md.includes('_Diffed 100% locally with [EvalDiff](https://evaldiff.miaodui.workers.dev/)_'));

    // Strict Privacy-by-Default check: ZERO raw input/output leaked, ZERO "undefined"
    assert.ok(!md.includes('CONFIDENTIAL_RAW_INPUT'), 'PR comment must never leak raw input text');
    assert.ok(!md.includes('CONFIDENTIAL_BASE_OUT'), 'PR comment must never leak baseline output text');
    assert.ok(!md.includes('CONFIDENTIAL_CAND_OUT'), 'PR comment must never leak candidate output text');
    assert.ok(!md.includes('undefined'), 'PR comment must never print undefined');

    // 10b. Stdout pipe mode: --pr-comment -
    let pipeExit = 0;
    let pipeStdout = '';
    try {
      execFileSync(process.execPath, [gateCli, baseFile, candFile, '--max-removed', '0', '--pr-comment', '-'], {
        encoding: 'utf8',
        stdio: 'pipe'
      });
    } catch (err) {
      pipeExit = err.status;
      pipeStdout = (err.stdout || '').trim();
    }
    assert.equal(pipeExit, 1);
    assert.equal(pipeStdout, md.trim());

    // 10c. Regression with NO reason field renders cleanly (no "undefined", no empty quotes)
    const noReasonCand = path.join(tmpDir, 'no_reason_cand.jsonl');
    fs.writeFileSync(
      noReasonCand,
      JSON.stringify({ id: 'clip-001', input: 'SECRET', output: 'SECRET_OUT', score: 0 }) + '\n',
      'utf8'
    );
    let nrOut = '';
    try {
      execFileSync(process.execPath, [gateCli, baseFile, noReasonCand, '--pr-comment', '-'], {
        encoding: 'utf8',
        stdio: 'pipe'
      });
    } catch (err) {
      nrOut = err.stdout || '';
    }
    assert.ok(nrOut.includes('- **Top regression:** `clip-001` (`1 → 0`, `-1`)'));
    assert.ok(!nrOut.includes('undefined'));
    assert.ok(!nrOut.includes('SECRET'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('11. v0.4.2 Tri-state inconclusive bucket (status=inconclusive/skipped or passed=null) never miscounts as pass or regression', async () => {
  const gateCli = path.join(__dirname, 'bin', 'evaldiff-gate.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_inconclusive_'));
  const baseFile = path.join(tmpDir, 'base.jsonl');
  const candFile = path.join(tmpDir, 'cand.jsonl');

  try {
    fs.writeFileSync(
      baseFile,
      [
        JSON.stringify({ id: 'phx-001', input: 'SECRET_PROMPT_1', output: 'A', score: 1 }),
        JSON.stringify({ id: 'phx-002', input: 'SECRET_PROMPT_2', output: 'B', score: 1 }),
        JSON.stringify({ id: 'phx-003', input: 'SECRET_PROMPT_3', output: 'C', score: 1 }),
        JSON.stringify({ id: 'phx-004', input: 'SECRET_PROMPT_4', output: 'D', score: 0 })
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      candFile,
      [
        JSON.stringify({
          id: 'phx-001',
          input: 'SECRET_PROMPT_1',
          output: 'A2',
          status: 'inconclusive',
          reason: 'Judge timed out before returning a verdict.'
        }),
        JSON.stringify({
          id: 'phx-002',
          input: 'SECRET_PROMPT_2',
          output: 'B2',
          passed: null,
          rationale: 'Insufficient context to score faithfully.'
        }),
        JSON.stringify({
          id: 'phx-003',
          input: 'SECRET_PROMPT_3',
          output: 'C2',
          status: 'skipped'
        }),
        JSON.stringify({
          id: 'phx-004',
          input: 'SECRET_PROMPT_4',
          output: 'D2',
          score: 1
        })
      ].join('\n') + '\n',
      'utf8'
    );

    const diff = await compareEvalFiles(baseFile, candFile);
    assert.equal(diff.summary.regressions, 0, 'Inconclusive cases must NOT be counted as regressions');
    assert.equal(diff.summary.unchanged, 0, 'Inconclusive cases must NOT be counted as unchanged/pass');
    assert.equal(diff.summary.improvements, 1);
    assert.equal(diff.summary.inconclusiveCount, 3);
    assert.deepEqual(diff.summary.inconclusiveCaseIds, ['phx-001', 'phx-002', 'phx-003']);
    assert.equal(diff.summary.scoredMatched, 1, 'Only scored non-inconclusive rows affect avgScoreDelta');
    assert.equal(diff.summary.avgScoreDelta, 1);

    // CLI with --max-regressions 0 --max-removed 0 MUST PASS (exit 0) and list 3 inconclusive in --pr-comment
    const prOut = execFileSync(
      process.execPath,
      [gateCli, baseFile, candFile, '--max-regressions', '0', '--max-removed', '0', '--pr-comment', '-'],
      { encoding: 'utf8' }
    );
    assert.ok(prOut.includes('**EvalDiff CI Gate [PASS]** — **0 regressions · 0 missing cases · 1 improvement · 3 inconclusive** (avg score delta: +1.00)'));
    assert.ok(prOut.includes('- **Inconclusive:** `phx-001` — "Judge timed out before returning a verdict."'));
    assert.ok(prOut.includes('- **Inconclusive:** `phx-002` — "Insufficient context to score faithfully."'));
    assert.ok(prOut.includes('- **Inconclusive:** `phx-003`'));
    assert.ok(!prOut.includes('SECRET_PROMPT'), 'Inconclusive PR comment must never leak raw prompts');
    assert.ok(!prOut.includes('undefined'), 'Must never print undefined');

    // JSON mode includes inconclusiveCount & inconclusiveCaseIds
    const jsonOut = execFileSync(
      process.execPath,
      [gateCli, baseFile, candFile, '--max-regressions', '0', '--max-removed', '0', '--json'],
      { encoding: 'utf8' }
    );
    const gate = JSON.parse(jsonOut);
    assert.equal(gate.passed, true);
    assert.equal(gate.inconclusiveCount, 3);
    assert.deepEqual(gate.inconclusiveCaseIds, ['phx-001', 'phx-002', 'phx-003']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('12. v0.4.3 Candidate-only inconclusive row (@DevAtzma scenario) enters inconclusive bucket instead of added', async () => {
  const gateCli = path.join(__dirname, 'bin', 'evaldiff-gate.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_v043_cand_inc_'));
  const baseFile = path.join(tmpDir, 'base.jsonl');
  const candFile = path.join(tmpDir, 'cand.jsonl');

  try {
    fs.writeFileSync(
      baseFile,
      JSON.stringify({ id: 'late_write', status: 'fail', passed: false, cli_exit: 1 }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      candFile,
      [
        JSON.stringify({ id: 'late_write', status: 'pass', passed: true, cli_exit: 0 }),
        JSON.stringify({
          id: 'missing_profile_control',
          status: 'inconclusive',
          passed: null,
          reason: 'retrieval_coverage_not_established',
          cli_exit: 4
        })
      ].join('\n') + '\n',
      'utf8'
    );

    const diff = await compareEvalFiles(baseFile, candFile);
    assert.equal(diff.summary.regressions, 0);
    assert.equal(diff.summary.removedCount, 0);
    assert.equal(diff.summary.improvements, 1);
    assert.equal(diff.summary.inconclusiveCount, 1);
    assert.equal(diff.summary.addedCases, 0);
    assert.equal(diff.summary.addedCount, 0);
    assert.deepEqual(diff.summary.inconclusiveCaseIds, ['missing_profile_control']);

    const incCase = diff.cases.find((c) => c.id === 'missing_profile_control');
    assert.ok(incCase);
    assert.equal(incCase.status, 'inconclusive');
    assert.equal(incCase.candidateOnly, true);
    assert.equal(incCase.reason, 'retrieval_coverage_not_established');

    // Standalone HTML report surfaces candidate-only inconclusive case + reason
    const html = generateHtmlReport(diff);
    assert.ok(html.includes('missing_profile_control'));
    assert.ok(html.includes('INCONCLUSIVE'));
    assert.ok(html.includes('retrieval_coverage_not_established'));

    // 12a. Combined --pr-comment - --json
    const jsonOut = execFileSync(
      process.execPath,
      [gateCli, baseFile, candFile, '--pr-comment', '-', '--json'],
      { encoding: 'utf8' }
    );
    const gate = JSON.parse(jsonOut);
    assert.equal(gate.passed, true);
    assert.equal(gate.regressedCount, 0);
    assert.equal(gate.removedCount, 0);
    assert.equal(gate.improvedCount, 1);
    assert.equal(gate.inconclusiveCount, 1);
    assert.equal(gate.addedCount, 0);
    assert.ok(gate.inconclusiveCaseIds.includes('missing_profile_control'));
    assert.ok(gate.prComment && typeof gate.prComment.markdown === 'string');
    assert.ok(gate.prComment.markdown.includes('0 regressions · 0 missing cases · 1 improvement · 1 inconclusive'));
    assert.ok(gate.prComment.markdown.includes('missing_profile_control'));
    assert.ok(gate.prComment.markdown.includes('retrieval_coverage_not_established'));

    // 12b. Pure Markdown stdout mode: --pr-comment - (without --json)
    const prOut = execFileSync(
      process.execPath,
      [gateCli, baseFile, candFile, '--pr-comment', '-'],
      { encoding: 'utf8' }
    );
    assert.ok(prOut.includes('0 regressions · 0 missing cases · 1 improvement · 1 inconclusive'));
    assert.ok(prOut.includes('missing_profile_control'));
    assert.ok(prOut.includes('retrieval_coverage_not_established'));
    assert.ok(!prOut.includes('undefined'));

    // 12c. Normal non-inconclusive candidate-only row remains "added" (100% backward compatible)
    const candWithAdded = path.join(tmpDir, 'cand_added.jsonl');
    fs.writeFileSync(
      candWithAdded,
      fs.readFileSync(candFile, 'utf8') +
        JSON.stringify({ id: 'brand_new_case', status: 'pass', passed: true }) + '\n',
      'utf8'
    );
    const diff2 = await compareEvalFiles(baseFile, candWithAdded);
    assert.equal(diff2.summary.addedCases, 1);
    assert.equal(diff2.summary.addedCount, 1);
    assert.equal(diff2.summary.inconclusiveCount, 1);
    const addedCase = diff2.cases.find((c) => c.id === 'brand_new_case');
    assert.equal(addedCase.status, 'added');
    assert.equal(addedCase.candidateOnly, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('13. v0.5.1 GitHub Actions Marketplace action.yml metadata, zero input-injection safety & action-runner end-to-end', () => {
  const actionPath = path.join(__dirname, 'action.yml');
  const runnerPath = path.join(__dirname, 'bin', 'action-runner.js');
  assert.ok(fs.existsSync(actionPath), 'action.yml must exist at repository root');
  assert.ok(fs.existsSync(runnerPath), 'bin/action-runner.js must exist');

  const yamlText = fs.readFileSync(actionPath, 'utf8');

  // 13a. Required GitHub Actions Marketplace metadata & composite runner
  assert.ok(/name:\s*['"]EvalDiff LLM Eval CI Gate['"]/.test(yamlText), 'Missing Marketplace name');
  assert.ok(/author:\s*['"]Miaodui Engineering['"]/.test(yamlText), 'Missing author');
  assert.ok(/description:\s*['"].+['"]/.test(yamlText), 'Missing description');
  assert.ok(/branding:\s*[\r\n]+\s+icon:\s*['"]git-pull-request['"]/.test(yamlText), 'Missing branding.icon');
  assert.ok(/color:\s*['"]blue['"]/.test(yamlText), 'Missing branding.color');
  assert.ok(/using:\s*['"]composite['"]/.test(yamlText), 'runs.using must be composite');

  for (const inputName of [
    'baseline',
    'candidate',
    'max-regressions',
    'max-removed',
    'max-score-drop',
    'pr-comment-file',
    'html-report',
    'license-key'
  ]) {
    assert.ok(yamlText.includes(`  ${inputName}:`), `Missing action input: ${inputName}`);
  }
  for (const outputName of [
    'passed',
    'regressions',
    'missing-cases',
    'inconclusive',
    'improvements',
    'pr-comment-file',
    'html-report'
  ]) {
    assert.ok(yamlText.includes(`  ${outputName}:`), `Missing action output: ${outputName}`);
  }

  // 13b. Strict anti-injection check: ZERO direct ${{ inputs.* }} inside any run: script
  const runLines = yamlText.split(/\r?\n/).filter((line) => /^\s*run:\s*/.test(line));
  assert.ok(runLines.length > 0, 'action.yml must define at least one run: step');
  for (const rl of runLines) {
    assert.ok(!rl.includes('${{ inputs.'), `Security violation: direct input interpolation in run: ${rl}`);
  }
  const runBlockMatches = yamlText.match(/run:\s*\|[\s\S]*?(?=\n\s*-\s|\n\S|$)/g) || [];
  for (const block of runBlockMatches) {
    assert.ok(!block.includes('${{ inputs.'), 'Security violation: direct input interpolation in multiline run block');
  }

  // 13c. End-to-end execution of bin/action-runner.js writing GITHUB_OUTPUT & GITHUB_STEP_SUMMARY (with secret non-leak check)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_action_e2e_'));
  const baseFile = path.join(tmpDir, 'base.jsonl');
  const candFile = path.join(tmpDir, 'cand.jsonl');
  const ghOutFile = path.join(tmpDir, 'github_output.txt');
  const ghSumFile = path.join(tmpDir, 'github_summary.md');
  const prFile = path.join(tmpDir, 'pr-comment.md');
  const htmlFile = path.join(tmpDir, 'audit.html');
  const fakeSecretKey = 'EVD-TEAM-TOPSECRET-9999';

  try {
    fs.writeFileSync(
      baseFile,
      [
        JSON.stringify({ id: 'act-1', input: 'SECRET_IN_1', output: 'A', score: 0 }),
        JSON.stringify({ id: 'act-2', input: 'SECRET_IN_2', output: 'B', score: 1 })
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(
      candFile,
      [
        JSON.stringify({ id: 'act-1', input: 'SECRET_IN_1', output: 'A2', score: 1 }),
        JSON.stringify({ id: 'act-2', input: 'SECRET_IN_2', output: 'B2', score: 1 }),
        JSON.stringify({ id: 'act-3', status: 'inconclusive', passed: null, reason: 'judge_abstained' })
      ].join('\n') + '\n',
      'utf8'
    );
    fs.writeFileSync(ghOutFile, '', 'utf8');
    fs.writeFileSync(ghSumFile, '', 'utf8');

    const stdout = execFileSync(process.execPath, [runnerPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        INPUT_BASELINE: baseFile,
        INPUT_CANDIDATE: candFile,
        INPUT_MAX_REGRESSIONS: '0',
        INPUT_MAX_REMOVED: '0',
        INPUT_MAX_SCORE_DROP: '0.02',
        INPUT_PR_COMMENT_FILE: prFile,
        INPUT_HTML_REPORT: htmlFile,
        EVALDIFF_LICENSE_KEY: fakeSecretKey,
        GITHUB_OUTPUT: ghOutFile,
        GITHUB_STEP_SUMMARY: ghSumFile
      }
    });

    const outContent = fs.readFileSync(ghOutFile, 'utf8');
    const sumContent = fs.readFileSync(ghSumFile, 'utf8');
    assert.ok(outContent.includes('passed=true'));
    assert.ok(outContent.includes('regressions=0'));
    assert.ok(outContent.includes('missing-cases=0'));
    assert.ok(outContent.includes('inconclusive=1'));
    assert.ok(outContent.includes('improvements=1'));
    assert.ok(outContent.includes(`pr-comment-file=${prFile}`));
    assert.ok(outContent.includes(`html-report=${htmlFile}`));

    assert.ok(sumContent.includes('**EvalDiff CI Gate [PASS]**'));
    assert.ok(sumContent.includes('judge_abstained'));
    assert.ok(fs.existsSync(htmlFile), 'HTML report must be written');

    // Strict secret non-leakage check
    assert.ok(!stdout.includes(fakeSecretKey), 'license-key must NEVER be printed to stdout');
    assert.ok(!outContent.includes(fakeSecretKey), 'license-key must NEVER leak into GITHUB_OUTPUT');
    assert.ok(!sumContent.includes(fakeSecretKey), 'license-key must NEVER leak into GITHUB_STEP_SUMMARY');
    assert.ok(!sumContent.includes('SECRET_IN_'), 'Raw inputs must NEVER leak into GITHUB_STEP_SUMMARY');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('14. v0.5.2 Zero-dependency Ed25519 offline license verification (AppSumo EVD-AS-*) works 100% offline & rejects 1-char tamper', async () => {
  const crypto = require('crypto');

  // 14a. Embedded production Ed25519 public key is valid SPKI DER and rejects forged keys
  const prodPub = crypto.createPublicKey({
    key: Buffer.from(APPSUMO_ED25519_PUBLIC_KEY_SPKI_B64, 'base64'),
    format: 'der',
    type: 'spki'
  });
  assert.equal(prodPub.asymmetricKeyType, 'ed25519');

  // Generate an ephemeral Ed25519 keypair in memory for cryptographic unit testing (zero real codes in repo)
  const { publicKey: testPub, privateKey: testPriv } = crypto.generateKeyPairSync('ed25519');
  const testId = 'TEST8899';
  const validSig = crypto.sign(null, Buffer.from(`EVD-AS:${testId}`, 'utf8'), testPriv).toString('base64url');
  const validKey = `EVD-AS-${testId}-${validSig}`;

  // Forged against production public key MUST fail
  assert.equal(verifyOfflineSignedKey(validKey).ok, false);
  assert.equal(verifyOfflineSignedKey(validKey).error, 'Invalid AppSumo license key signature.');

  // Valid against matching test public key MUST pass
  const okCheck = verifyOfflineSignedKey(validKey, { publicKey: testPub });
  assert.equal(okCheck.ok, true);
  assert.equal(okCheck.id, testId);
  assert.equal(okCheck.tier, APPSUMO_TIER_LABEL);

  // Flip 1 char in signature -> immediately rejected
  const lastChar = validSig.slice(-1);
  const flippedChar = lastChar === 'A' ? 'B' : 'A';
  const tamperedSigKey = `EVD-AS-${testId}-${validSig.slice(0, -1)}${flippedChar}`;
  assert.equal(verifyOfflineSignedKey(tamperedSigKey, { publicKey: testPub }).ok, false);

  // Flip 1 char in ID -> immediately rejected
  const tamperedIdKey = `EVD-AS-TEST8890-${validSig}`;
  assert.equal(verifyOfflineSignedKey(tamperedIdKey, { publicKey: testPub }).ok, false);

  // 14b. VS Code activateLicenseKey + validateLicenseKey under complete network outage (fetchImpl throws)
  const storage = createMockStorage();
  const offlineFetch = () => {
    throw new Error('offline');
  };

  const actFail = await activateLicenseKey(tamperedSigKey, {
    storage,
    fetchImpl: offlineFetch,
    publicKey: testPub
  });
  assert.equal(actFail.ok, false);
  assert.equal(actFail.error, 'Invalid AppSumo license key signature.');
  assert.equal(getCachedLicenseStatus(storage).isPro, false);

  const actOk = await activateLicenseKey(validKey, {
    storage,
    fetchImpl: offlineFetch,
    publicKey: testPub,
    nowMs: Date.parse('2026-12-15T00:00:00.000Z')
  });
  assert.equal(actOk.ok, true);
  assert.equal(actOk.record.tier, 'Solo Pro (AppSumo Lifetime)');
  assert.equal(actOk.record.status, 'granted');
  assert.equal(actOk.record.activationId, `offline-${testId}`);
  assert.equal(actOk.record.expiresAt, null);

  const cached = getCachedLicenseStatus(storage);
  assert.equal(cached.isPro, true);
  assert.equal(cached.tier, 'Solo Pro (AppSumo Lifetime)');

  const reval = await validateLicenseKey(storage, {
    fetchImpl: offlineFetch,
    publicKey: testPub
  });
  assert.equal(reval.ok, true);
  assert.equal(reval.record.tier, 'Solo Pro (AppSumo Lifetime)');

  // 14c. CLI isCliProLicensed validates EVD-AS-* offline and rejects tampered EVD-AS-* keys
  const cliOk = isCliProLicensed({ EVALDIFF_LICENSE_KEY: validKey }, { publicKey: testPub });
  assert.equal(cliOk.isPro, true);
  assert.equal(cliOk.tier, 'Solo Pro (AppSumo Lifetime)');

  const cliBad = isCliProLicensed({ EVALDIFF_LICENSE_KEY: tamperedSigKey }, { publicKey: testPub });
  assert.equal(cliBad.isPro, false);

  // 14d. End-to-end CLI --html-report MUST reject forged EVD-AS-* key (falls back to 10-case Free preview)
  const demoBase = path.join(__dirname, 'samples', 'demo_65_baseline.jsonl');
  const demoCand = path.join(__dirname, 'samples', 'demo_65_candidate.jsonl');
  const gateCli = path.join(__dirname, 'bin', 'evaldiff-gate.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_appsumo_cli_'));
  const htmlPath = path.join(tmpDir, 'forged.html');
  try {
    execFileSync(
      process.execPath,
      [gateCli, demoBase, demoCand, '--max-regressions', '20', '--max-score-drop', '0.5', '--html-report', htmlPath],
      { encoding: 'utf8', env: { ...process.env, EVALDIFF_LICENSE_KEY: validKey } }
    );
    const html = fs.readFileSync(htmlPath, 'utf8');
    const rowCount = (html.match(/class="eval-row /g) || []).length;
    assert.equal(rowCount, 10, 'Forged EVD-AS-* key must NOT unlock unlimited CLI HTML report');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
