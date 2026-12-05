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
  LICENSE_STATE_KEY,
  getCachedLicenseStatus,
  activateLicenseKey,
  validateLicenseKey,
  deactivateLocalLicense,
  maskLicenseKey
} = require('./src/licenseManager.js');
const {
  DEFAULTS,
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
  assert.equal(mockValidate.calls[0].body.activation_id, 'act_cache_1');
  assert.equal(getCachedLicenseStatus(storage, Date.parse('2026-12-02T00:00:00.000Z')).isPro, true);

  await deactivateLocalLicense(storage);
  const cleared = getCachedLicenseStatus(storage);
  assert.equal(cleared.isPro, false);
  assert.equal(cleared.record, null);
});

test('5. v0.3.0 Free 50-row cutpoint accurately reports hidden regressions vs Pro unlimited + HTML audit report', async () => {
  assert.equal(DEFAULTS.freeDiffRowLimit, 50);

  const demoBase = path.join(__dirname, 'samples', 'demo_65_baseline.jsonl');
  const demoCand = path.join(__dirname, 'samples', 'demo_65_candidate.jsonl');

  // Free mode: 50-row cutpoint on 65-row built-in demo
  const freeDiff = await compareEvalFiles(demoBase, demoCand, { maxCases: 50 });
  assert.equal(freeDiff.summary.freeTierCapped, true);
  assert.equal(freeDiff.summary.totalCases, 50);
  assert.equal(freeDiff.summary.totalAvailableCases, 65);
  assert.equal(freeDiff.summary.hiddenCasesCount, 15);
  assert.equal(freeDiff.summary.hiddenRegressionsCount, 4);
  assert.equal(freeDiff.summary.totalRegressionsAll, freeDiff.summary.regressions + 4);

  const badge = generateMarkdownPrBadge(freeDiff);
  assert.ok(badge.includes('EvalDiff Local Regression Check'));
  assert.ok(badge.includes('50 of 65 cases'));

  // Pro mode: all 65 rows + CI Gate banner in HTML report
  const proDiff = await compareEvalFiles(demoBase, demoCand, { maxCases: Infinity });
  assert.equal(proDiff.summary.freeTierCapped, false);
  assert.equal(proDiff.summary.totalCases, 65);
  assert.equal(proDiff.summary.hiddenRegressionsCount, 0);
  assert.equal(proDiff.summary.regressions, freeDiff.summary.totalRegressionsAll);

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

    // Expect exit code 0 when thresholds are generous
    const passStdout = execFileSync(process.execPath, [
      gateCli,
      demoBase,
      demoCand,
      '--max-regressions', '20',
      '--max-score-drop', '0.5'
    ], { encoding: 'utf8' });
    const passReport = JSON.parse(passStdout);
    assert.equal(passReport.passed, true);
    assert.equal(passReport.exitCode, 0);

    const yaml = generateCiGateWorkflowYaml({ maxRegressions: 0, maxScoreDrop: 0.02 });
    assert.ok(yaml.includes('node bin/evaldiff-gate.js'));
    assert.ok(yaml.includes('--max-regressions 0'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
