import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  POLAR_ORG_ID,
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
  compareEvalFiles,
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
  const nowMs = Date.parse('2026-11-29T12:00:00.000Z');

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

  // Offline cached check makes 0 network calls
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

  // Before expiry -> Pro active offline
  const before = getCachedLicenseStatus(storage, Date.parse('2026-11-30T12:00:00.000Z'));
  assert.equal(before.isPro, true);
  assert.equal(before.expired, false);

  // After expiry -> Automatically falls back to Free offline
  const after = getCachedLicenseStatus(storage, Date.parse('2026-12-02T00:00:00.000Z'));
  assert.equal(after.isPro, false);
  assert.equal(after.expired, true);
  assert.equal(after.tier, 'Free');

  // Explicit online re-validation renews expiresAt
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

  // Local deactivation resets cleanly to Free
  await deactivateLocalLicense(storage);
  const cleared = getCachedLicenseStatus(storage);
  assert.equal(cleared.isPro, false);
  assert.equal(cleared.record, null);
});

test('5. Free 100-case truncation vs Pro unlimited diffing + standalone HTML audit report & PR badge', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaldiff_pro_test_'));
  const baseFile = path.join(tmpDir, 'base_120.jsonl');
  const candFile = path.join(tmpDir, 'cand_120.jsonl');

  try {
    const baseLines = [];
    const candLines = [];
    for (let i = 1; i <= 120; i += 1) {
      const id = `case-${String(i).padStart(3, '0')}`;
      const isReg = i % 10 === 0;
      baseLines.push(
        JSON.stringify({
          id,
          prompt: `Prompt #${i} <script>alert(${i})</script>`,
          output: `Baseline answer ${i}`,
          score: 0.9,
          latency_ms: 500
        })
      );
      candLines.push(
        JSON.stringify({
          id,
          prompt: `Prompt #${i} <script>alert(${i})</script>`,
          output: isReg ? `Regressed answer ${i}` : `Improved answer ${i}`,
          score: isReg ? 0.4 : 0.95,
          latency_ms: 480
        })
      );
    }
    fs.writeFileSync(baseFile, baseLines.join('\n'), 'utf8');
    fs.writeFileSync(candFile, candLines.join('\n'), 'utf8');

    // Free mode: capped at 100 cases
    const freeDiff = await compareEvalFiles(baseFile, candFile, { maxCases: 100 });
    assert.equal(freeDiff.summary.freeTierCapped, true);
    assert.equal(freeDiff.summary.totalCases, 100);
    assert.equal(freeDiff.summary.totalAvailableCases, 120);
    assert.equal(freeDiff.summary.hiddenCasesCount, 20);
    assert.equal(freeDiff.cases.length, 100);

    // Free Markdown PR Badge works cleanly
    const badge = generateMarkdownPrBadge(freeDiff);
    assert.ok(badge.includes('EvalDiff Local Regression Check'));
    assert.ok(badge.includes('base_120.jsonl'));
    assert.ok(badge.includes('evaldiff.miaodui.workers.dev'));

    // Pro mode: unlimited (all 120 cases) + standalone HTML audit report
    const proDiff = await compareEvalFiles(baseFile, candFile, { maxCases: Infinity });
    assert.equal(proDiff.summary.freeTierCapped, false);
    assert.equal(proDiff.summary.totalCases, 120);
    assert.equal(proDiff.summary.regressions, 12);
    assert.equal(proDiff.summary.improvements, 108);

    const html = generateHtmlReport(proDiff, { 'case-120': 'fail' });
    assert.ok(html.includes('<!DOCTYPE html>'));
    assert.ok(html.includes('case-120'));
    assert.ok(!html.includes('<script>alert(120)</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(120)&lt;/script&gt;'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
