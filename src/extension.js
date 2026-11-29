'use strict';

const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  DEFAULTS,
  streamParseJsonl,
  compareEvalFiles,
  queryDiffCases,
  generateHtmlReport,
  generateCsvReport,
  generateMarkdownPrBadge
} = require('./diffEngine');
const {
  POLAR_SOLO_CHECKOUT,
  POLAR_TEAM_CHECKOUT,
  getCachedLicenseStatus,
  activateLicenseKey,
  validateLicenseKey,
  deactivateLocalLicense,
  maskLicenseKey
} = require('./licenseManager');

let activeSession = null;

/**
 * Reads extension settings & 100% offline cached license state (ZERO background network calls).
 */
function getRuntimeState(context) {
  const cfg = vscode.workspace.getConfiguration('evaldiff');
  const license = getCachedLicenseStatus(context.globalState);
  return {
    pageSize: cfg.get('pageSize', DEFAULTS.pageSize),
    maxFileSizeMB: cfg.get('maxFileSizeMB', DEFAULTS.maxFileSizeMB),
    maxBufferedBytes: cfg.get('maxBufferedMB', 64) * 1024 * 1024,
    scoreRegressionThreshold: cfg.get('scoreRegressionThreshold', DEFAULTS.scoreRegressionThreshold),
    freeDiffRowLimit: Math.min(100, cfg.get('freeDiffRowLimit', DEFAULTS.freeDiffRowLimit)),
    polarCheckoutUrl: cfg.get('polarCheckoutUrl', POLAR_SOLO_CHECKOUT) || POLAR_SOLO_CHECKOUT,
    polarTeamCheckoutUrl: cfg.get('polarTeamCheckoutUrl', POLAR_TEAM_CHECKOUT) || POLAR_TEAM_CHECKOUT,
    isPro: license.isPro,
    tier: license.tier,
    licenseExpired: license.expired,
    licenseRecord: license.record
  };
}

function makeReviewStateKey(baselinePath, candidatePath) {
  const hash = crypto
    .createHash('sha1')
    .update(`${baselinePath}::${candidatePath}`)
    .digest('hex')
    .slice(0, 16);
  return `evaldiff.reviews.${hash}`;
}

async function pickTwoJsonlFiles(uri, selectedUris) {
  if (Array.isArray(selectedUris) && selectedUris.length === 2) {
    return [selectedUris[0].fsPath, selectedUris[1].fsPath];
  }

  let baselinePath = uri && uri.fsPath && uri.fsPath.endsWith('.jsonl') ? uri.fsPath : null;

  if (!baselinePath) {
    const basePick = await vscode.window.showOpenDialog({
      canSelectMany: false,
      title: 'Step 1/2: Select BASELINE Eval JSONL File (Read-Only)',
      filters: { 'JSONL Files': ['jsonl', 'ndjson'] }
    });
    if (!basePick || basePick.length === 0) {
      return null;
    }
    baselinePath = basePick[0].fsPath;
  }

  const candPick = await vscode.window.showOpenDialog({
    canSelectMany: false,
    title: 'Step 2/2: Select CANDIDATE Eval JSONL File (Read-Only)',
    filters: { 'JSONL Files': ['jsonl', 'ndjson'] }
  });
  if (!candPick || candPick.length === 0) {
    return null;
  }

  return [baselinePath, candPick[0].fsPath];
}

async function reloadActiveDiffSession(context) {
  if (!activeSession || activeSession.mode !== 'diff' || !activeSession.panel) {
    return;
  }
  const state = getRuntimeState(context);
  const diffResult = await compareEvalFiles(activeSession.baselinePath, activeSession.candidatePath, {
    maxFileSizeMB: state.maxFileSizeMB,
    maxBufferedBytes: state.maxBufferedBytes,
    scoreRegressionThreshold: state.scoreRegressionThreshold,
    maxCases: state.isPro ? Infinity : state.freeDiffRowLimit
  });
  activeSession.diffResult = diffResult;
  activeSession.panel.webview.html = buildDiffWebviewHtml(state.isPro, state.tier);
}

async function activateLicenseFlow(context) {
  const state = getRuntimeState(context);
  const keyInput = await vscode.window.showInputBox({
    title: 'EvalDiff: Activate Pro License Key',
    prompt: 'Enter your Polar.sh license key to unlock unlimited diffing & HTML/CSV regression reports (connects to api.polar.sh once to activate).',
    placeHolder: 'EVD-SOLO-XXXX-XXXX or EVD-TEAM-XXXX-XXXX',
    ignoreFocusOut: true
  });

  if (keyInput === undefined) {
    return false;
  }

  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'EvalDiff: Activating license key via Polar.sh...',
      cancellable: false
    },
    () =>
      activateLicenseKey(keyInput, {
        storage: context.globalState,
        deviceLabel: `EvalDiff (${os.hostname()})`
      })
  );

  if (!result.ok) {
    const choice = await vscode.window.showErrorMessage(
      `EvalDiff License Activation Failed: ${result.error}`,
      'Try Again',
      'Upgrade to Pro ($29/yr)'
    );
    if (choice === 'Try Again') {
      return activateLicenseFlow(context);
    }
    if (choice === 'Upgrade to Pro ($29/yr)') {
      vscode.env.openExternal(vscode.Uri.parse(state.polarCheckoutUrl));
    }
    return false;
  }

  vscode.window.showInformationMessage(
    `EvalDiff ${result.record.tier} activated! Unlimited JSONL diffing & offline HTML/CSV audit reports are now unlocked.`
  );
  await reloadActiveDiffSession(context);
  return true;
}

async function manageLicenseFlow(context) {
  const state = getRuntimeState(context);

  if (!state.isPro) {
    const title = state.licenseExpired
      ? 'EvalDiff License Expired (Free Mode Active)'
      : 'EvalDiff Free Tier (Up to 100 cases/diff)';
    const pick = await vscode.window.showQuickPick(
      [
        { label: '$(key) Activate Pro License Key', action: 'activate', detail: 'Enter your Polar.sh Solo Pro or Team Pro key' },
        { label: '$(rocket) Upgrade to Solo Pro ($29/yr)', action: 'buySolo', detail: 'Unlimited diffing + HTML/CSV audit reports via Polar.sh' },
        { label: '$(organization) Upgrade to Team 5-Seat ($99/yr)', action: 'buyTeam', detail: '5 seats + consolidated invoice via Polar.sh' }
      ],
      { title, placeHolder: 'Select an option' }
    );
    if (!pick) return;
    if (pick.action === 'activate') {
      await activateLicenseFlow(context);
    } else if (pick.action === 'buySolo') {
      vscode.env.openExternal(vscode.Uri.parse(state.polarCheckoutUrl));
    } else if (pick.action === 'buyTeam') {
      vscode.env.openExternal(vscode.Uri.parse(state.polarTeamCheckoutUrl));
    }
    return;
  }

  const rec = state.licenseRecord;
  const expText = rec && rec.expiresAt ? `Expires: ${rec.expiresAt.slice(0, 10)}` : 'No expiry date set';
  const pick = await vscode.window.showQuickPick(
    [
      {
        label: `$(verified) Active: ${state.tier} (${maskLicenseKey(rec.key)})`,
        action: 'noop',
        detail: `${expText} · Last validated: ${(rec.validatedAt || '').slice(0, 10)}`
      },
      {
        label: '$(sync) Re-validate License Online (Polar.sh)',
        action: 'revalidate',
        detail: 'Explicitly check subscription renewal status with Polar.sh'
      },
      {
        label: '$(trash) Deactivate License on This Device',
        action: 'deactivate',
        detail: 'Clears local license cache and reverts to Free tier'
      }
    ],
    { title: `EvalDiff License Status — ${state.tier}`, placeHolder: 'Manage your local Pro license' }
  );

  if (!pick || pick.action === 'noop') return;

  if (pick.action === 'revalidate') {
    const res = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'EvalDiff: Re-validating license with Polar.sh...',
        cancellable: false
      },
      () => validateLicenseKey(context.globalState)
    );
    if (res.ok) {
      vscode.window.showInformationMessage(`EvalDiff ${res.record.tier} license verified active.`);
    } else {
      vscode.window.showWarningMessage(`EvalDiff License Check: ${res.error}`);
    }
    await reloadActiveDiffSession(context);
  } else if (pick.action === 'deactivate') {
    await deactivateLocalLicense(context.globalState);
    vscode.window.showInformationMessage(
      'EvalDiff license cleared on this device. To free a seat before activating on another machine, manage activations in your Polar.sh customer portal.'
    );
    await reloadActiveDiffSession(context);
  }
}

async function exportReportFlow(context, format = 'html') {
  if (!activeSession || activeSession.mode !== 'diff') {
    vscode.window.showInformationMessage('Open an EvalDiff comparison first before exporting a report.');
    return;
  }
  const state = getRuntimeState(context);
  if (!state.isPro) {
    const choice = await vscode.window.showInformationMessage(
      'Exporting standalone offline HTML/CSV Regression Audit Reports is a Pro feature ($29/yr Solo or $99/yr Team 5-Seat via Polar.sh).',
      'Activate License Key',
      'Upgrade to Pro ($29/yr)',
      'Team 5-Seat ($99/yr)'
    );
    if (choice === 'Activate License Key') {
      const ok = await activateLicenseFlow(context);
      if (ok) {
        return exportReportFlow(context, format);
      }
    } else if (choice === 'Upgrade to Pro ($29/yr)') {
      vscode.env.openExternal(vscode.Uri.parse(state.polarCheckoutUrl));
    } else if (choice === 'Team 5-Seat ($99/yr)') {
      vscode.env.openExternal(vscode.Uri.parse(state.polarTeamCheckoutUrl));
    }
    return;
  }

  const ext = format === 'csv' ? 'csv' : 'html';
  const defaultName = `evaldiff_regression_report_${Date.now()}.${ext}`;
  const saveUri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(path.dirname(activeSession.candidatePath), defaultName)),
    filters: ext === 'csv' ? { 'CSV Report': ['csv'] } : { 'HTML Audit Report': ['html'] }
  });
  if (!saveUri) {
    return;
  }

  const content =
    ext === 'csv'
      ? generateCsvReport(activeSession.diffResult, activeSession.reviews)
      : generateHtmlReport(activeSession.diffResult, activeSession.reviews);

  await fs.promises.writeFile(saveUri.fsPath, content, 'utf8');
  vscode.window.showInformationMessage(
    `EvalDiff ${ext.toUpperCase()} audit report saved to ${path.basename(saveUri.fsPath)}`
  );
}

function getNonce() {
  return crypto.randomBytes(16).toString('hex');
}

function buildDiffWebviewHtml(isPro, tierLabel) {
  const nonce = getNonce();
  const safeTier = String(tierLabel || (isPro ? 'Solo Pro' : 'Free')).replace(/</g, '&lt;');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>EvalDiff Workbench</title>
  <style>
    :root {
      --bg: var(--vscode-editor-background);
      --fg: var(--vscode-editor-foreground);
      --card: var(--vscode-sideBar-background, rgba(128,128,128,0.08));
      --border: var(--vscode-panel-border, rgba(128,128,128,0.25));
      --muted: var(--vscode-descriptionForeground, #888);
      --accent: var(--vscode-button-background, #007acc);
      --accent-fg: var(--vscode-button-foreground, #fff);
      --danger: #f87171;
      --success: #4ade80;
      --warn: #fbbf24;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 16px; background: var(--bg); color: var(--fg); font-family: var(--vscode-font-family); font-size: 13px; }
    .header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 14px; }
    .title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .title { font-size: 18px; font-weight: 700; }
    .tier-pill { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: ${isPro ? 'rgba(74,222,128,0.2)' : 'rgba(148,163,184,0.2)'}; color: ${isPro ? '#4ade80' : '#cbd5e1'}; }
    .subtitle { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .pro-banner {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px;
      padding: 10px 14px; border-radius: 6px; margin-bottom: 14px;
      background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .btn {
      border: 1px solid var(--border); background: transparent; color: var(--fg);
      padding: 5px 10px; border-radius: 4px; cursor: pointer; font-size: 12px;
    }
    .btn:hover { opacity: 0.9; }
    .btn-primary { background: var(--accent); color: var(--accent-fg); border-color: transparent; font-weight: 600; }
    .btn-active { background: var(--accent); color: var(--accent-fg); border-color: transparent; }
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px; margin-bottom: 14px; }
    .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; }
    .kpi-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.4px; }
    .kpi-val { font-size: 19px; font-weight: 700; margin-top: 4px; }
    .neg { color: var(--danger); }
    .pos { color: var(--success); }
    .warn { color: var(--warn); }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
    input[type="search"], select {
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      border: 1px solid var(--border); border-radius: 4px; padding: 5px 8px; font-size: 12px;
    }
    input[type="search"] { min-width: 220px; flex: 1; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 12px; margin-bottom: 12px; }
    .card-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
    .badge { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
    .badge-regression { background: rgba(248,113,113,0.2); color: #fca5a5; }
    .badge-improvement { background: rgba(74,222,128,0.2); color: #86efac; }
    .badge-unchanged { background: rgba(148,163,184,0.2); color: #cbd5e1; }
    .badge-added { background: rgba(56,189,248,0.2); color: #7dd3fc; }
    .badge-removed { background: rgba(251,191,36,0.2); color: #fde68a; }
    .badge-unscored { background: rgba(148,163,184,0.15); color: #94a3b8; }
    .prompt-box { background: rgba(0,0,0,0.15); border: 1px solid var(--border); border-radius: 4px; padding: 8px; margin-bottom: 8px; white-space: pre-wrap; font-family: var(--vscode-editor-font-family); font-size: 12px; }
    .diff-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 820px) { .diff-grid { grid-template-columns: 1fr; } }
    .pane { border: 1px solid var(--border); border-radius: 4px; padding: 8px; white-space: pre-wrap; word-break: break-word; font-family: var(--vscode-editor-font-family); font-size: 12px; }
    .pane-title { font-size: 11px; color: var(--muted); margin-bottom: 4px; font-family: var(--vscode-font-family); font-weight: 600; }
    .diff-add { background: rgba(34,197,94,0.28); text-decoration: none; border-radius: 2px; padding: 0 2px; }
    .diff-del { background: rgba(239,68,68,0.28); text-decoration: line-through; border-radius: 2px; padding: 0 2px; }
    .pager { display: flex; justify-content: space-between; align-items: center; margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); }
    .review-pass { border-color: var(--success); color: var(--success); }
    .review-fail { border-color: var(--danger); color: var(--danger); }
    .empty { text-align: center; padding: 36px; color: var(--muted); }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="title-row">
        <span class="title">EvalDiff — AI Eval Regression Workbench</span>
        <span class="tier-pill">${safeTier}</span>
      </div>
      <div class="subtitle" id="filesSubtitle">Loading read-only streaming diff...</div>
    </div>
    <div style="display:flex; gap:6px; flex-wrap:wrap;">
      <button class="btn" id="btnCopyPrBadge">Copy PR Badge</button>
      <button class="btn" id="btnExportHtml">Export HTML Report ${isPro ? '' : '[Pro]'}</button>
      <button class="btn" id="btnExportCsv">Export CSV ${isPro ? '' : '[Pro]'}</button>
      <button class="btn" id="btnLicense">${isPro ? 'License Status' : 'Activate Key'}</button>
    </div>
  </div>

  <div class="pro-banner" id="proBanner" style="display:${isPro ? 'none' : 'flex'};">
    <div id="proBannerText">
      <strong>100% Local &amp; Read-Only</strong> · Free tier compares up to 100 cases with summary KPIs.
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <button class="btn" id="btnActivateKeyBanner">Activate License Key</button>
      <button class="btn btn-primary" id="btnUnlockPro">Upgrade to Pro ($29/yr)</button>
      <button class="btn" id="btnUnlockTeam">Team 5-Seat ($99/yr)</button>
    </div>
  </div>

  <div class="kpi-grid" id="kpiGrid"></div>

  <div class="toolbar">
    <button class="btn btn-active" data-status="all">All</button>
    <button class="btn" data-status="regression">Regressions</button>
    <button class="btn" data-status="improvement">Improvements</button>
    <button class="btn" data-status="unchanged">Unchanged</button>
    <button class="btn" data-status="added">Added</button>
    <button class="btn" data-status="removed">Removed</button>
    <input type="search" id="searchInput" placeholder="Filter by Case ID, prompt, or output..." />
    <select id="reviewFilter">
      <option value="all">Review: All</option>
      <option value="unreviewed">Unreviewed</option>
      <option value="pass">Marked Pass</option>
      <option value="fail">Marked Fail</option>
    </select>
    <select id="sortSelect">
      <option value="regressionFirst">Sort: Regressions First</option>
      <option value="scoreDeltaAsc">Sort: Worst Score Δ</option>
      <option value="scoreDeltaDesc">Sort: Best Score Δ</option>
      <option value="latencyDeltaDesc">Sort: Slowest Latency Δ</option>
      <option value="id">Sort: Case ID</option>
    </select>
  </div>

  <div id="casesContainer"></div>

  <div class="pager">
    <div id="pagerInfo">Page 1 / 1</div>
    <div style="display:flex; gap:8px;">
      <button class="btn" id="btnPrev">← Prev Page</button>
      <button class="btn" id="btnNext">Next Page →</button>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const state = { status: 'all', reviewStatus: 'all', search: '', sortBy: 'regressionFirst', page: 1, totalPages: 1 };

    function esc(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function renderDiffSegments(segs) {
      return (segs || []).map(seg => {
        const s = esc(seg.value);
        if (seg.type === 'added') return '<ins class="diff-add">' + s + '</ins>';
        if (seg.type === 'removed') return '<del class="diff-del">' + s + '</del>';
        return s;
      }).join('');
    }

    function requestPage() {
      vscode.postMessage({ type: 'queryPage', query: state });
    }

    document.querySelectorAll('[data-status]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-status]').forEach(b => b.classList.remove('btn-active'));
        btn.classList.add('btn-active');
        state.status = btn.getAttribute('data-status');
        state.page = 1;
        requestPage();
      });
    });

    let searchTimer = null;
    document.getElementById('searchInput').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.search = e.target.value;
        state.page = 1;
        requestPage();
      }, 150);
    });

    document.getElementById('reviewFilter').addEventListener('change', (e) => {
      state.reviewStatus = e.target.value;
      state.page = 1;
      requestPage();
    });

    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      state.page = 1;
      requestPage();
    });

    document.getElementById('btnPrev').addEventListener('click', () => {
      if (state.page > 1) { state.page -= 1; requestPage(); }
    });
    document.getElementById('btnNext').addEventListener('click', () => {
      if (state.page < state.totalPages) { state.page += 1; requestPage(); }
    });
    document.getElementById('btnCopyPrBadge').addEventListener('click', () => {
      vscode.postMessage({ type: 'copyPrBadge' });
    });
    document.getElementById('btnUnlockPro').addEventListener('click', () => {
      vscode.postMessage({ type: 'unlockPro', tier: 'solo' });
    });
    document.getElementById('btnUnlockTeam').addEventListener('click', () => {
      vscode.postMessage({ type: 'unlockPro', tier: 'team' });
    });
    document.getElementById('btnActivateKeyBanner').addEventListener('click', () => {
      vscode.postMessage({ type: 'activateLicense' });
    });
    document.getElementById('btnLicense').addEventListener('click', () => {
      vscode.postMessage({ type: 'manageLicense' });
    });
    document.getElementById('btnExportHtml').addEventListener('click', () => {
      vscode.postMessage({ type: 'exportReport', format: 'html' });
    });
    document.getElementById('btnExportCsv').addEventListener('click', () => {
      vscode.postMessage({ type: 'exportReport', format: 'csv' });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type !== 'pageData') return;

      const s = msg.summary;
      document.getElementById('filesSubtitle').textContent =
        'Baseline: ' + s.baselineFile + '  vs  Candidate: ' + s.candidateFile + '  (Read-Only Streaming Mode)';

      if (s.freeTierCapped) {
        document.getElementById('proBannerText').innerHTML =
          '<strong>Showing ' + s.totalCases + ' of ' + s.totalAvailableCases + ' cases on Free tier</strong> · ' +
          s.hiddenCasesCount + ' additional cases + HTML/CSV audit reports unlocked in Pro.';
      }

      const fmtPct = (v) => ((v || 0) * 100).toFixed(1) + '%';
      const fmtSigned = (v, unit) => v === null || v === undefined ? 'N/A' : (v > 0 ? '+' : '') + v + (unit || '');

      document.getElementById('kpiGrid').innerHTML = [
        { label: 'Cases Compared', val: s.totalCases + (s.freeTierCapped ? ' / ' + s.totalAvailableCases : ''), cls: '' },
        { label: 'Regressions', val: s.regressions + ' (' + fmtPct(s.regressionRate) + ')', cls: s.regressions > 0 ? 'neg' : 'pos' },
        { label: 'Improvements', val: s.improvements + ' (' + fmtPct(s.winRate) + ')', cls: 'pos' },
        { label: 'Avg Score Δ', val: fmtSigned(s.avgScoreDelta, ''), cls: (s.avgScoreDelta || 0) < 0 ? 'neg' : 'pos' },
        { label: 'Avg Latency Δ', val: fmtSigned(s.avgLatencyDeltaMs, ' ms'), cls: (s.avgLatencyDeltaMs || 0) > 0 ? 'warn' : 'pos' },
        { label: 'Malformed Lines', val: s.baselineMalformedCount + ' / ' + s.candidateMalformedCount, cls: (s.baselineMalformedCount + s.candidateMalformedCount) > 0 ? 'warn' : '' }
      ].map(k => '<div class="kpi"><div class="kpi-label">' + k.label + '</div><div class="kpi-val ' + k.cls + '">' + esc(k.val) + '</div></div>').join('');

      const p = msg.pageData;
      state.page = p.page;
      state.totalPages = p.totalPages;
      document.getElementById('pagerInfo').textContent =
        'Page ' + p.page + ' of ' + p.totalPages + ' (' + p.totalFiltered + ' matching cases · ' + p.pageSize + '/page)';
      document.getElementById('btnPrev').disabled = p.page <= 1;
      document.getElementById('btnNext').disabled = p.page >= p.totalPages;

      const container = document.getElementById('casesContainer');
      if (!p.items.length) {
        container.innerHTML = '<div class="empty">No cases match the current filter.</div>';
        return;
      }

      container.innerHTML = p.items.map(c => {
        const scoreStr = (c.baselineScore !== null ? c.baselineScore : '—') + ' → ' + (c.candidateScore !== null ? c.candidateScore : '—');
        const deltaStr = c.scoreDelta !== null ? ' (' + (c.scoreDelta > 0 ? '+' : '') + c.scoreDelta + ')' : '';
        const latStr = c.latencyDeltaMs !== null ? ' · Latency Δ: ' + (c.latencyDeltaMs > 0 ? '+' : '') + c.latencyDeltaMs + 'ms' : '';
        const tokStr = c.tokenDelta !== null ? ' · Tokens Δ: ' + (c.tokenDelta > 0 ? '+' : '') + c.tokenDelta : '';

        return '<div class="card">' +
          '<div class="card-head">' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
              '<strong>' + esc(c.id) + '</strong>' +
              '<span class="badge badge-' + esc(c.status) + '">' + esc(c.status.toUpperCase()) + '</span>' +
              '<span style="color:var(--muted);font-size:12px;">Score: ' + esc(scoreStr + deltaStr + latStr + tokStr) + '</span>' +
            '</div>' +
            '<div style="display:flex;gap:6px;">' +
              '<button class="btn ' + (c.reviewStatus === 'pass' ? 'review-pass' : '') + '" data-review-id="' + esc(c.id) + '" data-review-val="pass">✓ Pass</button>' +
              '<button class="btn ' + (c.reviewStatus === 'fail' ? 'review-fail' : '') + '" data-review-id="' + esc(c.id) + '" data-review-val="fail">✕ Fail</button>' +
              '<button class="btn" data-review-id="' + esc(c.id) + '" data-review-val="unreviewed">Clear</button>' +
            '</div>' +
          '</div>' +
          '<div class="prompt-box"><strong>Prompt:</strong> ' + esc(c.prompt || '(empty)') + '</div>' +
          '<div class="diff-grid">' +
            '<div class="pane"><div class="pane-title">BASELINE OUTPUT</div>' + esc(c.baselineOutput || '(none)') + '</div>' +
            '<div class="pane"><div class="pane-title">CANDIDATE OUTPUT (INLINE DIFF)</div>' + renderDiffSegments(c.textDiff) + '</div>' +
          '</div>' +
        '</div>';
      }).join('');

      container.querySelectorAll('[data-review-id]').forEach(btn => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'setReview',
            caseId: btn.getAttribute('data-review-id'),
            reviewStatus: btn.getAttribute('data-review-val'),
            query: state
          });
        });
      });
    });

    requestPage();
  </script>
</body>
</html>`;
}

function buildSingleInspectorHtml(parsed) {
  const nonce = getNonce();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>EvalDiff Single JSONL Inspector</title>
  <style>
    body { margin: 0; padding: 16px; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); font-family: var(--vscode-font-family); font-size: 13px; }
    .meta { color: var(--vscode-descriptionForeground); margin-bottom: 12px; font-size: 12px; }
    .card { border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25)); border-radius: 6px; padding: 10px; margin-bottom: 10px; }
    pre { white-space: pre-wrap; word-break: break-word; font-family: var(--vscode-editor-font-family); font-size: 12px; margin: 4px 0; }
    .pager { display: flex; gap: 8px; align-items: center; margin-top: 12px; }
    button { padding: 4px 10px; cursor: pointer; }
  </style>
</head>
<body>
  <h2>Read-Only JSONL Inspector — ${parsed.fileName.replace(/</g, '&lt;')}</h2>
  <div class="meta">Valid rows: ${parsed.validCount} · Malformed lines: ${parsed.malformedCount} · Truncated: ${parsed.truncated ? parsed.truncationReason : 'No'}</div>
  <div id="list"></div>
  <div class="pager">
    <button id="prevBtn">← Prev</button>
    <span id="pageLabel"></span>
    <button id="nextBtn">Next →</button>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let page = 1;
    let totalPages = 1;
    function esc(s) { return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
    function load() { vscode.postMessage({ type: 'singlePage', page }); }
    document.getElementById('prevBtn').onclick = () => { if (page > 1) { page--; load(); } };
    document.getElementById('nextBtn').onclick = () => { if (page < totalPages) { page++; load(); } };
    window.addEventListener('message', (e) => {
      if (e.data.type !== 'singlePageData') return;
      page = e.data.page; totalPages = e.data.totalPages;
      document.getElementById('pageLabel').textContent = 'Page ' + page + ' / ' + totalPages;
      document.getElementById('list').innerHTML = e.data.items.map(r =>
        '<div class="card"><strong>' + esc(r.id) + '</strong> (line ' + r.lineNumber + ' · score: ' + (r.score ?? 'N/A') + ' · latency: ' + (r.latencyMs ?? 'N/A') + 'ms)' +
        '<pre><strong>Prompt:</strong> ' + esc(r.prompt) + '</pre>' +
        '<pre><strong>Output:</strong> ' + esc(r.output) + '</pre></div>'
      ).join('');
    });
    load();
  </script>
</body>
</html>`;
}

function activate(context) {
  const compareCmd = vscode.commands.registerCommand('evaldiff.compareJsonl', async (uri, selectedUris) => {
    try {
      const picked = await pickTwoJsonlFiles(uri, selectedUris);
      if (!picked) {
        return;
      }
      const [baselinePath, candidatePath] = picked;
      const state = getRuntimeState(context);
      const reviewKey = makeReviewStateKey(baselinePath, candidatePath);
      const reviews = { ...(context.workspaceState.get(reviewKey, {})) };

      const diffResult = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'EvalDiff: Streaming & comparing JSONL files (Read-Only)...',
          cancellable: false
        },
        () =>
          compareEvalFiles(baselinePath, candidatePath, {
            maxFileSizeMB: state.maxFileSizeMB,
            maxBufferedBytes: state.maxBufferedBytes,
            scoreRegressionThreshold: state.scoreRegressionThreshold,
            maxCases: state.isPro ? Infinity : state.freeDiffRowLimit
          })
      );

      const panel = vscode.window.createWebviewPanel(
        'evaldiffWorkbench',
        `EvalDiff: ${path.basename(baselinePath)} vs ${path.basename(candidatePath)}`,
        vscode.ViewColumn.One,
        { enableScripts: true, retainContextWhenHidden: false }
      );

      activeSession = { mode: 'diff', panel, baselinePath, candidatePath, diffResult, reviews, reviewKey };
      panel.webview.html = buildDiffWebviewHtml(state.isPro, state.tier);

      panel.webview.onDidReceiveMessage(async (msg) => {
        if (!activeSession || activeSession.mode !== 'diff') {
          return;
        }
        const curState = getRuntimeState(context);
        if (msg.type === 'queryPage') {
          const pageData = queryDiffCases(activeSession.diffResult, {
            ...(msg.query || {}),
            pageSize: curState.pageSize,
            reviews: activeSession.reviews
          });
          panel.webview.postMessage({
            type: 'pageData',
            summary: activeSession.diffResult.summary,
            pageData
          });
        } else if (msg.type === 'setReview') {
          activeSession.reviews[msg.caseId] = msg.reviewStatus;
          await context.workspaceState.update(activeSession.reviewKey, activeSession.reviews);
          const pageData = queryDiffCases(activeSession.diffResult, {
            ...(msg.query || {}),
            pageSize: curState.pageSize,
            reviews: activeSession.reviews
          });
          panel.webview.postMessage({
            type: 'pageData',
            summary: activeSession.diffResult.summary,
            pageData
          });
        } else if (msg.type === 'copyPrBadge') {
          const md = generateMarkdownPrBadge(activeSession.diffResult);
          await vscode.env.clipboard.writeText(md);
          vscode.window.showInformationMessage('EvalDiff PR Regression Badge copied to clipboard!');
        } else if (msg.type === 'unlockPro') {
          const targetUrl = msg.tier === 'team' ? curState.polarTeamCheckoutUrl : curState.polarCheckoutUrl;
          vscode.env.openExternal(vscode.Uri.parse(targetUrl));
        } else if (msg.type === 'activateLicense') {
          await activateLicenseFlow(context);
        } else if (msg.type === 'manageLicense') {
          await manageLicenseFlow(context);
        } else if (msg.type === 'exportReport') {
          await exportReportFlow(context, msg.format);
        }
      });

      panel.onDidDispose(() => {
        if (activeSession && activeSession.reviewKey === reviewKey) {
          activeSession = null;
        }
      });
    } catch (err) {
      vscode.window.showErrorMessage(`EvalDiff Error: ${err.message}`);
    }
  });

  const inspectCmd = vscode.commands.registerCommand('evaldiff.inspectSingleJsonl', async (uri) => {
    try {
      let targetPath = uri && uri.fsPath ? uri.fsPath : null;
      if (!targetPath) {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          title: 'Select Eval JSONL File (Read-Only)',
          filters: { 'JSONL Files': ['jsonl', 'ndjson'] }
        });
        if (!picked || picked.length === 0) {
          return;
        }
        targetPath = picked[0].fsPath;
      }

      const state = getRuntimeState(context);
      const parsed = await streamParseJsonl(targetPath, {
        maxFileSizeMB: state.maxFileSizeMB,
        maxBufferedBytes: state.maxBufferedBytes
      });

      const panel = vscode.window.createWebviewPanel(
        'evaldiffSingleInspector',
        `EvalDiff Inspect: ${parsed.fileName}`,
        vscode.ViewColumn.One,
        { enableScripts: true }
      );

      let recordsRef = parsed.records;
      panel.webview.html = buildSingleInspectorHtml(parsed);

      panel.webview.onDidReceiveMessage((msg) => {
        if (msg.type !== 'singlePage' || !recordsRef) {
          return;
        }
        const totalPages = Math.max(1, Math.ceil(recordsRef.length / state.pageSize));
        const page = Math.max(1, Math.min(totalPages, Number(msg.page) || 1));
        const start = (page - 1) * state.pageSize;
        panel.webview.postMessage({
          type: 'singlePageData',
          page,
          totalPages,
          items: recordsRef.slice(start, start + state.pageSize)
        });
      });

      panel.onDidDispose(() => {
        recordsRef = null;
      });
    } catch (err) {
      vscode.window.showErrorMessage(`EvalDiff Inspect Error: ${err.message}`);
    }
  });

  const exportCmd = vscode.commands.registerCommand('evaldiff.exportHtmlReport', () =>
    exportReportFlow(context, 'html')
  );
  const activateCmd = vscode.commands.registerCommand('evaldiff.activateLicense', () =>
    activateLicenseFlow(context)
  );
  const manageCmd = vscode.commands.registerCommand('evaldiff.manageLicense', () =>
    manageLicenseFlow(context)
  );

  context.subscriptions.push(compareCmd, inspectCmd, exportCmd, activateCmd, manageCmd);
}

function deactivate() {
  activeSession = null;
}

module.exports = {
  activate,
  deactivate
};
