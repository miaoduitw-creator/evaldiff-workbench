'use strict';

const os = require('os');
const crypto = require('crypto');

// === POLAR_PUBLIC_CONFIG (LIVE One-Time Checkout URLs, zero private tokens) ===
const POLAR_ORG_ID = 'cee83864-4522-4f7a-922d-0e06fde34200';
const POLAR_SOLO_CHECKOUT = 'https://buy.polar.sh/polar_cl_KDDZ0gOu4Xi6FjVuTavYJZ7HgQAhRg9jvgQ0q0JuDOA';
const POLAR_TEAM_CHECKOUT = 'https://buy.polar.sh/polar_cl_uUPsvBiUjHmivEgpWxkLxgcH95bSl0WfzXBtY2sIFCx';
// ==============================================================================

// === APPSUMO_OFFLINE_ED25519_PUBLIC_KEY (SPKI DER base64, public verification only) ===
const APPSUMO_ED25519_PUBLIC_KEY_SPKI_B64 = 'MCowBQYDK2VwAyEAp7L2hPnn2LnjbiD/oCg75yIkzVepH5RNyiDwE6Di8i8=';
const APPSUMO_TIER_LABEL = 'Solo Pro (AppSumo Lifetime)';
const APPSUMO_KEY_REGEX = /^EVD-AS-([A-Z0-9]{8})-([A-Za-z0-9_-]{86})$/;
// ======================================================================================

let cachedDefaultPublicKeyObj = null;

function resolveAppSumoPublicKey(overrideKey) {
  if (overrideKey) {
    if (typeof overrideKey === 'string') {
      if (overrideKey.includes('BEGIN PUBLIC KEY')) {
        return crypto.createPublicKey(overrideKey);
      }
      return crypto.createPublicKey({
        key: Buffer.from(overrideKey, 'base64'),
        format: 'der',
        type: 'spki'
      });
    }
    return overrideKey;
  }
  if (!cachedDefaultPublicKeyObj) {
    cachedDefaultPublicKeyObj = crypto.createPublicKey({
      key: Buffer.from(APPSUMO_ED25519_PUBLIC_KEY_SPKI_B64, 'base64'),
      format: 'der',
      type: 'spki'
    });
  }
  return cachedDefaultPublicKeyObj;
}

/**
 * 100% offline, zero-dependency Ed25519 signature verification for AppSumo EVD-AS-* keys.
 * Format: EVD-AS-<8 uppercase alnum ID>-<base64url(64-byte Ed25519 signature over "EVD-AS:<ID>")>
 */
function verifyOfflineSignedKey(rawKey, options = {}) {
  const key = String(rawKey || '').trim();
  const match = APPSUMO_KEY_REGEX.exec(key);
  if (!match) {
    return { ok: false, error: 'Invalid AppSumo license key signature.' };
  }
  const id = match[1];
  const sigPart = match[2];
  try {
    const sigBuf = Buffer.from(sigPart, 'base64url');
    if (sigBuf.length !== 64 || sigBuf.toString('base64url') !== sigPart) {
      return { ok: false, error: 'Invalid AppSumo license key signature.' };
    }
    const pubKeyObj = resolveAppSumoPublicKey(options.publicKey || options.publicKeyPem);
    const verified = crypto.verify(null, Buffer.from(`EVD-AS:${id}`, 'utf8'), pubKeyObj, sigBuf);
    if (!verified) {
      return { ok: false, error: 'Invalid AppSumo license key signature.' };
    }
    return {
      ok: true,
      id,
      key,
      tier: APPSUMO_TIER_LABEL
    };
  } catch (_) {
    return { ok: false, error: 'Invalid AppSumo license key signature.' };
  }
}

const POLAR_ACTIVATE_URL = 'https://api.polar.sh/v1/customer-portal/license-keys/activate';
const POLAR_VALIDATE_URL = 'https://api.polar.sh/v1/customer-portal/license-keys/validate';
const POLAR_API_VERSION = '2026-10';

const TEAM_BENEFIT_IDS = Object.freeze(
  new Set([
    '5061c5b9-92a6-4718-aef9-faf35ba4915d',
    '712ae82b-be30-4d46-aee0-b7cb6e33cba4'
  ])
);

const LICENSE_STATE_KEY = 'evaldiff.polarLicense.v1';

function detectTier(key, benefitId) {
  const rawKey = String(key || '').trim();
  if (rawKey.startsWith('EVD-AS-')) {
    return APPSUMO_TIER_LABEL;
  }
  const normalizedKey = rawKey.toUpperCase();
  if (normalizedKey.startsWith('EVD-TEAM-')) {
    return 'Team Pro';
  }
  if (benefitId && TEAM_BENEFIT_IDS.has(String(benefitId).trim())) {
    return 'Team Pro';
  }
  return 'Solo Pro';
}

function maskLicenseKey(key) {
  const s = String(key || '').trim();
  if (s.length <= 8) {
    return s ? '****' : '';
  }
  return `${s.slice(0, Math.min(9, s.length - 4))}****${s.slice(-4)}`;
}

function isLicenseCacheActive(cached, nowMs = Date.now()) {
  if (!cached || typeof cached !== 'object') {
    return false;
  }
  if (!cached.key || !cached.activationId) {
    return false;
  }
  if (cached.status && cached.status !== 'granted') {
    return false;
  }
  if (cached.expiresAt) {
    const expMs = Date.parse(cached.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return false;
    }
  }
  return true;
}

/**
 * 100% offline cached license check (ZERO background network requests).
 */
function getCachedLicenseStatus(storage, nowMs = Date.now()) {
  const cached = storage && typeof storage.get === 'function'
    ? storage.get(LICENSE_STATE_KEY, null)
    : null;

  if (!cached || !cached.key || !cached.activationId) {
    return {
      isPro: false,
      tier: 'Free',
      expired: false,
      record: null
    };
  }

  let expired = false;
  if (cached.expiresAt) {
    const expMs = Date.parse(cached.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      expired = true;
    }
  }

  const active = isLicenseCacheActive(cached, nowMs);
  return {
    isPro: active,
    tier: active ? (cached.tier || detectTier(cached.key, cached.benefitId)) : 'Free',
    expired,
    record: cached
  };
}

function parsePolarErrorDetail(bodyJson, statusCode) {
  if (bodyJson && typeof bodyJson === 'object') {
    if (typeof bodyJson.detail === 'string' && bodyJson.detail.trim()) {
      return bodyJson.detail.trim();
    }
    if (Array.isArray(bodyJson.detail) && bodyJson.detail.length > 0) {
      const first = bodyJson.detail[0];
      if (first && typeof first.msg === 'string') {
        return first.msg;
      }
    }
    if (typeof bodyJson.error === 'string' && bodyJson.error.trim()) {
      return bodyJson.error.trim();
    }
  }
  if (statusCode === 404) {
    return 'License key not found for EvalDiff.';
  }
  if (statusCode === 403) {
    return 'License key activation limit reached or license revoked.';
  }
  if (statusCode === 422) {
    return 'Invalid license key format or organization mismatch.';
  }
  return `Polar activation failed (HTTP ${statusCode}).`;
}

/**
 * Explicitly user-triggered activation against Polar Customer Portal API (no private token).
 * Validates once online, then caches locally in VS Code globalState for offline usage.
 */
async function activateLicenseKey(rawKey, options = {}) {
  const key = String(rawKey || '').trim();
  if (!key) {
    return { ok: false, error: 'License key cannot be empty.' };
  }

  const nowMs = options.nowMs ?? Date.now();
  const storage = options.storage || null;

  // 100% offline Ed25519 verification path for AppSumo EVD-AS-* keys (zero network requests)
  if (key.startsWith('EVD-AS-')) {
    const verified = verifyOfflineSignedKey(key, options);
    if (!verified.ok) {
      return { ok: false, error: 'Invalid AppSumo license key signature.' };
    }
    const record = {
      key,
      activationId: `offline-${verified.id}`,
      tier: APPSUMO_TIER_LABEL,
      benefitId: null,
      status: 'granted',
      expiresAt: null,
      validatedAt: new Date(nowMs).toISOString()
    };
    if (storage && typeof storage.update === 'function') {
      await storage.update(LICENSE_STATE_KEY, record);
    }
    return { ok: true, record };
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: 'Fetch API is unavailable in this runtime.' };
  }

  const organizationId = options.organizationId || POLAR_ORG_ID;
  const deviceLabel = options.deviceLabel || `EvalDiff (${os.hostname()})`;

  let res;
  try {
    res = await fetchImpl(POLAR_ACTIVATE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Polar-Version': POLAR_API_VERSION
      },
      body: JSON.stringify({
        key,
        organization_id: organizationId,
        label: deviceLabel
      })
    });
  } catch (netErr) {
    return { ok: false, error: `Network error contacting Polar.sh: ${netErr.message}` };
  }

  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }

  if (!res.ok) {
    return {
      ok: false,
      statusCode: res.status,
      error: parsePolarErrorDetail(data, res.status)
    };
  }

  const activationId = data && (data.id || data.activation_id);
  const lk = (data && data.license_key) || {};
  const status = lk.status || 'granted';
  const expiresAt = lk.expires_at || null;
  const benefitId = lk.benefit_id || (data && data.benefit_id) || null;

  if (!activationId) {
    return { ok: false, error: 'Unexpected response from Polar.sh (missing activation ID).' };
  }
  if (status !== 'granted') {
    return { ok: false, error: `License key is not active (status: ${status}).` };
  }
  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return { ok: false, error: 'This license key has already expired.' };
    }
  }

  const record = {
    key,
    activationId: String(activationId),
    tier: detectTier(key, benefitId),
    benefitId: benefitId ? String(benefitId) : null,
    status,
    expiresAt,
    validatedAt: new Date(nowMs).toISOString()
  };

  if (storage && typeof storage.update === 'function') {
    await storage.update(LICENSE_STATE_KEY, record);
  }

  return { ok: true, record };
}

/**
 * Explicitly user-triggered online re-validation against Polar Customer Portal API.
 */
async function validateLicenseKey(storage, options = {}) {
  const cached = storage && typeof storage.get === 'function'
    ? storage.get(LICENSE_STATE_KEY, null)
    : null;

  if (!cached || !cached.key || !cached.activationId) {
    return { ok: false, error: 'No activated license key found on this device.' };
  }

  const nowMs = options.nowMs ?? Date.now();

  // 100% offline Ed25519 re-validation for AppSumo EVD-AS-* keys (zero network requests)
  if (String(cached.key).trim().startsWith('EVD-AS-')) {
    const verified = verifyOfflineSignedKey(cached.key, options);
    if (!verified.ok) {
      return { ok: false, error: 'Invalid AppSumo license key signature.' };
    }
    const updated = {
      ...cached,
      activationId: `offline-${verified.id}`,
      tier: APPSUMO_TIER_LABEL,
      status: 'granted',
      expiresAt: null,
      validatedAt: new Date(nowMs).toISOString()
    };
    if (storage && typeof storage.update === 'function') {
      await storage.update(LICENSE_STATE_KEY, updated);
    }
    return { ok: true, record: updated, error: null };
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: 'Fetch API is unavailable in this runtime.' };
  }

  const organizationId = options.organizationId || POLAR_ORG_ID;

  let res;
  try {
    res = await fetchImpl(POLAR_VALIDATE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Polar-Version': POLAR_API_VERSION
      },
      body: JSON.stringify({
        key: cached.key,
        organization_id: organizationId,
        activation_id: cached.activationId
      })
    });
  } catch (netErr) {
    return { ok: false, error: `Network error contacting Polar.sh: ${netErr.message}` };
  }

  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }

  if (!res.ok) {
    return {
      ok: false,
      statusCode: res.status,
      error: parsePolarErrorDetail(data, res.status)
    };
  }

  const status = (data && data.status) || 'granted';
  const expiresAt = (data && data.expires_at) !== undefined ? data.expires_at : cached.expiresAt;
  const benefitId = (data && data.benefit_id) || cached.benefitId || null;

  const updated = {
    ...cached,
    status,
    expiresAt,
    benefitId,
    tier: detectTier(cached.key, benefitId),
    validatedAt: new Date(nowMs).toISOString()
  };

  if (storage && typeof storage.update === 'function') {
    await storage.update(LICENSE_STATE_KEY, updated);
  }

  const active = isLicenseCacheActive(updated, nowMs);
  return {
    ok: active,
    record: updated,
    error: active ? null : `License is no longer active (status: ${status}).`
  };
}

async function deactivateLocalLicense(storage) {
  if (storage && typeof storage.update === 'function') {
    await storage.update(LICENSE_STATE_KEY, undefined);
  }
  return { ok: true };
}

/**
 * Offline Pro license check for CLI (--html-report) via EVALDIFF_LICENSE_KEY
 * or optional local cached license file (zero network calls in CI).
 */
function isCliProLicensed(env = process.env, options = {}) {
  const fs = require('fs');
  const path = require('path');
  const envKey = env && typeof env.EVALDIFF_LICENSE_KEY === 'string'
    ? env.EVALDIFF_LICENSE_KEY.trim()
    : '';
  if (envKey.startsWith('EVD-AS-')) {
    const verified = verifyOfflineSignedKey(envKey, options);
    if (verified.ok) {
      return {
        isPro: true,
        source: 'env-offline-signed',
        tier: APPSUMO_TIER_LABEL
      };
    }
    return { isPro: false, source: 'invalid-appsumo', tier: 'Free' };
  }
  if (envKey && /^(EVD-|EVALDIFF-|[A-Z0-9]{4,}-[A-Z0-9]{4,})/i.test(envKey)) {
    return {
      isPro: true,
      source: 'env',
      tier: detectTier(envKey, null)
    };
  }

  const cachePath = options.cacheFilePath || path.join(os.homedir(), '.evaldiff', 'license.json');
  try {
    if (fs.existsSync(cachePath)) {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (cached && typeof cached.key === 'string' && cached.key.trim().startsWith('EVD-AS-')) {
        const verified = verifyOfflineSignedKey(cached.key, options);
        if (verified.ok) {
          return {
            isPro: true,
            source: 'local-cache-offline-signed',
            tier: APPSUMO_TIER_LABEL
          };
        }
        return { isPro: false, source: 'invalid-appsumo', tier: 'Free' };
      }
      if (isLicenseCacheActive(cached, options.nowMs ?? Date.now())) {
        return {
          isPro: true,
          source: 'local-cache',
          tier: cached.tier || detectTier(cached.key, cached.benefitId)
        };
      }
    }
  } catch (_) {
    // Ignore unreadable local cache in CI
  }

  return { isPro: false, source: 'none', tier: 'Free' };
}

module.exports = {
  POLAR_ORG_ID,
  POLAR_SOLO_CHECKOUT,
  POLAR_TEAM_CHECKOUT,
  POLAR_ACTIVATE_URL,
  POLAR_VALIDATE_URL,
  POLAR_API_VERSION,
  TEAM_BENEFIT_IDS,
  LICENSE_STATE_KEY,
  APPSUMO_ED25519_PUBLIC_KEY_SPKI_B64,
  APPSUMO_TIER_LABEL,
  verifyOfflineSignedKey,
  detectTier,
  maskLicenseKey,
  isLicenseCacheActive,
  getCachedLicenseStatus,
  activateLicenseKey,
  validateLicenseKey,
  deactivateLocalLicense,
  isCliProLicensed
};
