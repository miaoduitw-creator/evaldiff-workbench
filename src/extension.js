'use strict';

const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  FREE_ROW_LIMIT,
  DEFAULTS,
  escapeHtml,
  streamParseJsonl,
  compareEvalFiles,
  queryDiffCases,
  evaluateCiGate,
  generateCiGateWorkflowYaml,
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
    freeDiffRowLimit: Math.min(FREE_ROW_LIMIT, cfg.get('freeDiffRowLimit', FREE_ROW_LIMIT)),
    ciGateMaxRegressions: cfg.get('ciGateMaxRegressions', 0),
    ciGateMaxScoreDrop: cfg.get('ciGateMaxScoreDrop', 0.02),
    ciGateMaxRemoved: cfg.get('ciGateMaxRemoved', 0),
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
  activeSession.ciGate = evaluateCiGate(diffResult, {
    maxRegressions: state.ciGateMaxRegressions,
    maxScoreDrop: state.ciGateMaxScoreDrop,
    maxRemoved: state.ciGateMaxRemoved >= 0 ? state.ciGateMaxRemoved : null
  });
  activeSession.panel.webview.html = buildDiffWebviewHtml(state.isPro, state.tier);
}

async function activateLicenseFlow(context) {
  const state = getRuntimeState(context);
  const keyInput = await vscode.window.showInputBox({
    title: 'EvalDiff: Activate Pro License Key',
    prompt: '100% local JSONL processing (zero prompt uploads). Polar.sh keys validate once online then cache offline; AppSumo EVD-AS-* keys verify 100% offline via Ed25519.',
    placeHolder: 'EVD-SOLO-XXXX-XXXX, EVD-TEAM-XXXX-XXXX, or EVD-AS-...',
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
      'Get Solo Pro ($9 First-10)'
    );
    if (choice === 'Try Again') {
      return activateLicenseFlow(context);
    }
    if (choice === 'Get Solo Pro ($9 First-10)') {
      vscode.env.openExternal(vscode.Uri.parse(state.polarCheckoutUrl));
    }
    return false;
  }

  vscode.window.showInformationMessage(
    `EvalDiff ${result.record.tier} activated! Unlimited diffing, Offline HTML/CSV Audit Reports & CI Regression Gate unlocked.`
  );
  await reloadActiveDiffSession(context);
  return true;
}

async function manageLicenseFlow(context) {
  const state = getRuntimeState(context);

  if (!state.isPro) {
    const title = state.licenseExpired
      ? 'EvalDiff License Expired (Free Mode Active)'
      : 'EvalDiff Free Tier (20-row diff preview · 100% Local)';
    const pick = await vscode.window.showQuickPick(
      [
        { label: '$(key) Activate Pro License Key', action: 'activate', detail: 'Validates once online via Polar.sh, then caches offline' },
        { label: '$(rocket) Unlock Solo Pro — $9 First-10 Founding Price (69% off $29 · One-Time forever)', action: 'buySolo', detail: 'Limited to first 10 buyers · Instant offline key · 30-day no-questions-asked refund · 100% local (zero prompt upload)' },
        { label: '$(organization) Unlock Team 5-Seats — $49 One-Time (50% off $99 · First 5 teams)', action: 'buyTeam', detail: '15 Devices · Commercial VAT Invoice via Polar.sh · 30-day no-questions-asked refund' }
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
  const expText = rec && rec.expiresAt ? `Updates/Expiry: ${rec.expiresAt.slice(0, 10)}` : 'Perpetual One-Time License';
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
        detail: 'Explicitly check license status with Polar.sh'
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
      'EvalDiff license cleared on this device. To free a device slot, manage activations in your Polar.sh customer portal.'
    );
    await reloadActiveDiffSession(context);
  }
}

async function exportReportFlow(context, format = 'html') {
  if (!activeSession || activeSession.mode !== 'diff') {
    vscode.window.showInformationMessage('Open an EvalDiff comparison (or run "EvalDiff: Open Built-in Sample Diff Demo") first.');
    return;
  }
  const state = getRuntimeState(context);
  if (!state.isPro) {
    // Open rich frosted-glass preview directly inside Webview instead of a plain text toast
    if (activeSession.panel) {
      activeSession.panel.webview.postMessage({
        type: 'openReportPreview',
        format,
        summary: activeSession.diffResult.summary,
        ciGate: activeSession.ciGate,
        previewCases: activeSession.diffResult.cases.slice(0, 5)
      });
      return;
    }
    const choice = await vscode.window.showInformationMessage(
      'Exporting standalone Offline HTML/CSV Audit Reports is a Pro feature — $9 First-10 Founding Price (69% off $29 · Limited to first 10 buyers · One-Time forever) or $49 Team 5-Seats (50% off $99 · First 5 teams) · Instant offline key · 30-day no-questions-asked refund · 100% local (zero prompt upload).',
      'Activate License Key',
      'Unlock Solo Pro ($9 First-10)',
      'Team 5-Seats ($49 · 50% off $99)'
    );
    if (choice === 'Activate License Key') {
      const ok = await activateLicenseFlow(context);
      if (ok) return exportReportFlow(context, format);
    } else if (choice === 'Unlock Solo Pro ($9 First-10)') {
      vscode.env.openExternal(vscode.Uri.parse(state.polarCheckoutUrl));
    } else if (choice === 'Team 5-Seats ($49 · 50% off $99)') {
      vscode.env.openExternal(vscode.Uri.parse(state.polarTeamCheckoutUrl));
    }
    return;
  }

  const ext = format === 'csv' ? 'csv' : 'html';
  const defaultName = `evaldiff_audit_report_${Date.now()}.${ext}`;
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
      : generateHtmlReport(activeSession.diffResult, activeSession.reviews, { ciGate: activeSession.ciGate });

  await fs.promises.writeFile(saveUri.fsPath, content, 'utf8');
  vscode.window.showInformationMessage(
    `EvalDiff ${ext.toUpperCase()} audit report saved to ${path.basename(saveUri.fsPath)}`
  );
}

async function runCiGateFlow(context) {
  const state = getRuntimeState(context);
  let diffResult = activeSession && activeSession.mode === 'diff' ? activeSession.diffResult : null;
  let candidatePath = activeSession ? activeSession.candidatePath : null;

  if (!diffResult) {
    const picked = await pickTwoJsonlFiles();
    if (!picked) return;
    diffResult = await compareEvalFiles(picked[0], picked[1], {
      maxFileSizeMB: state.maxFileSizeMB,
      maxBufferedBytes: state.maxBufferedBytes,
      scoreRegressionThreshold: state.scoreRegressionThreshold,
      maxCases: Infinity
    });
    candidatePath = picked[1];
  }

  const maxRemovedVal = state.ciGateMaxRemoved >= 0 ? state.ciGateMaxRemoved : null;
  const gate = evaluateCiGate(diffResult, {
    maxRegressions: state.ciGateMaxRegressions,
    maxScoreDrop: state.ciGateMaxScoreDrop,
    maxRemoved: maxRemovedVal
  });

  const yamlSnippet = generateCiGateWorkflowYaml({
    baselineFile: diffResult.summary.baselineFile,
    candidateFile: diffResult.summary.candidateFile,
    maxRegressions: state.ciGateMaxRegressions,
    maxScoreDrop: state.ciGateMaxScoreDrop,
    maxRemoved: maxRemovedVal !== null ? maxRemovedVal : 0
  });

  const missingInfo = gate.removedCount > 0 ? ` · ${gate.missingCaseIdsPreview}` : '';
  const choice = await vscode.window.showInformationMessage(
    `CI Regression Gate [${gate.status}] — ${gate.summaryLabel}${missingInfo} (Exit Code: ${gate.exitCode})`,
    'Copy GitHub Actions YAML',
    'Save Gate JSON Report',
    'Copy JSON Summary'
  );

  if (choice === 'Copy GitHub Actions YAML') {
    await vscode.env.clipboard.writeText(yamlSnippet);
    vscode.window.showInformationMessage('GitHub Actions CI Regression Gate YAML copied to clipboard!');
  } else if (choice === 'Copy JSON Summary') {
    await vscode.env.clipboard.writeText(JSON.stringify(gate, null, 2));
    vscode.window.showInformationMessage('CI Regression Gate JSON summary copied to clipboard!');
  } else if (choice === 'Save Gate JSON Report') {
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(
        path.join(candidatePath ? path.dirname(candidatePath) : os.homedir(), 'evaldiff-ci-gate.json')
      ),
      filters: { 'JSON Report': ['json'] }
    });
    if (saveUri) {
      await fs.promises.writeFile(saveUri.fsPath, JSON.stringify(gate, null, 2), 'utf8');
      vscode.window.showInformationMessage(`Saved CI Gate report to ${path.basename(saveUri.fsPath)}`);
    }
  }
}

async function openDiffWorkbench(context, baselinePath, candidatePath, titlePrefix = 'EvalDiff') {
  const state = getRuntimeState(context);
  const reviewKey = makeReviewStateKey(baselinePath, candidatePath);
  const reviews = { ...(context.workspaceState.get(reviewKey, {})) };

  const diffResult = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'EvalDiff: Streaming & comparing JSONL files (100% Local · Read-Only)...',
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

  const ciGate = evaluateCiGate(diffResult, {
    maxRegressions: state.ciGateMaxRegressions,
    maxScoreDrop: state.ciGateMaxScoreDrop,
    maxRemoved: state.ciGateMaxRemoved >= 0 ? state.ciGateMaxRemoved : null
  });

  const panel = vscode.window.createWebviewPanel(
    'evaldiffWorkbench',
    `${titlePrefix}: ${path.basename(baselinePath)} vs ${path.basename(candidatePath)}`,
    vscode.ViewColumn.One,
    { enableScripts: true, retainContextWhenHidden: false }
  );

  activeSession = { mode: 'diff', panel, baselinePath, candidatePath, diffResult, ciGate, reviews, reviewKey };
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
        ciGate: activeSession.ciGate,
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
        ciGate: activeSession.ciGate,
        pageData
      });
    } else if (msg.type === 'copyPrBadge') {
      const md = generateMarkdownPrBadge(activeSession.diffResult);
      await vscode.env.clipboard.writeText(md);
      vscode.window.showInformationMessage('EvalDiff PR Regression Badge copied to clipboard!');
    } else if (msg.type === 'runCiGate') {
      await runCiGateFlow(context);
    } else if (msg.type === 'unlockPro') {
      const targetUrl = msg.tier === 'team' ? curState.polarTeamCheckoutUrl : curState.polarCheckoutUrl;
      vscode.env.openExternal(vscode.Uri.parse(targetUrl));
    } else if (msg.type === 'openProDemo') {
      vscode.env.openExternal(vscode.Uri.parse('https://evaldiff.miaodui.workers.dev/pro-report-demo.html'));
    } else if (msg.type === 'openGithubStar') {
      vscode.env.openExternal(vscode.Uri.parse('https://github.com/miaoduitw-creator/evaldiff-workbench'));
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
}

function getNonce() {
  return crypto.randomBytes(16).toString('hex');
}

function buildDiffWebviewHtml(isPro, tierLabel) {
  const nonce = getNonce();
  const safeTier = escapeHtml(tierLabel || (isPro ? 'Solo Pro' : 'Free'));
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
    .header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
    .title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .title { font-size: 18px; font-weight: 700; }
    .tier-pill { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: ${isPro ? 'rgba(74,222,128,0.2)' : 'rgba(148,163,184,0.2)'}; color: ${isPro ? '#4ade80' : '#cbd5e1'}; }
    .privacy-pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: rgba(16,185,129,0.14); border: 1px solid rgba(16,185,129,0.35); color: #86efac; }
    .subtitle { font-size: 12px; color: var(--muted); margin-top: 3px; }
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
    .badge-inconclusive { background: rgba(192,132,252,0.22); color: #e9d5ff; }
    .badge-unscored { background: rgba(148,163,184,0.15); color: #94a3b8; }
    .prompt-box { background: rgba(0,0,0,0.15); border: 1px solid var(--border); border-radius: 4px; padding: 8px; margin-bottom: 8px; white-space: pre-wrap; font-family: var(--vscode-editor-font-family); font-size: 12px; }
    .diff-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 820px) { .diff-grid { grid-template-columns: 1fr; } }
    .pane { border: 1px solid var(--border); border-radius: 4px; padding: 8px; white-space: pre-wrap; word-break: break-word; font-family: var(--vscode-editor-font-family); font-size: 12px; }
    .pane-title { font-size: 11px; color: var(--muted); margin-bottom: 4px; font-family: var(--vscode-font-family); font-weight: 600; }
    .diff-add { background: rgba(34,197,94,0.28); text-decoration: none; border-radius: 2px; padding: 0 2px; }
    .diff-del { background: rgba(239,68,68,0.28); text-decoration: line-through; border-radius: 2px; padding: 0 2px; }
    .locked-footer-card {
      margin-top: 14px; padding: 16px 18px; border-radius: 8px;
      background: linear-gradient(90deg, rgba(14,165,233,0.15), rgba(37,99,235,0.12));
      border: 1px solid rgba(56,189,248,0.5);
      display: none; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px;
    }
    .locked-title { font-size: 14px; font-weight: 700; margin-bottom: 4px; }
    .locked-sub { font-size: 12px; color: var(--muted); }
    .pager { display: flex; justify-content: space-between; align-items: center; margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); }
    .review-pass { border-color: var(--success); color: var(--success); }
    .review-fail { border-color: var(--danger); color: var(--danger); }
    .empty { text-align: center; padding: 36px; color: var(--muted); }

    /* Frosted-Glass HTML Audit Report Preview Modal */
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(0,0,0,0.72);
      display: none; align-items: center; justify-content: center; z-index: 99; padding: 20px;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      width: 100%; max-width: 820px; max-height: 90vh; overflow-y: auto;
      background: #0f172a; color: #e2e8f0; border: 1px solid #334155;
      border-radius: 10px; padding: 20px; box-shadow: 0 24px 60px rgba(0,0,0,0.6);
    }
    .modal-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
    .preview-table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 10px; }
    .preview-table th, .preview-table td { border-bottom: 1px solid #263449; padding: 8px; text-align: left; }
    .preview-table th { background: #162033; color: #cbd5e1; }
    .frosted-zone { position: relative; margin-top: 4px; overflow: hidden; border-radius: 6px; }
    .frosted-blur { filter: blur(4px); opacity: 0.45; pointer-events: none; user-select: none; }
    .frosted-overlay {
      position: absolute; inset: 0; display: flex; flex-direction: column;
      align-items: center; justify-content: center; text-align: center; padding: 18px;
      background: linear-gradient(180deg, rgba(15,23,42,0.35), rgba(15,23,42,0.92));
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="title-row">
        <span class="title">EvalDiff — AI Eval Regression Workbench</span>
        <span class="tier-pill">v0.5.2 · ${safeTier}</span>
        <span class="privacy-pill">100% Local JSONL · Zero Prompt Uploads</span>
      </div>
      <div class="subtitle" id="filesSubtitle">Loading read-only streaming diff...</div>
    </div>
    <div style="display:flex; gap:6px; flex-wrap:wrap;">
      <button class="btn" id="btnCopyPrBadge">Copy PR Badge</button>
      <button class="btn" id="btnCiGate">CI Gate</button>
      <button class="btn" id="btnExportHtml">Export HTML Report ${isPro ? '' : '[Pro]'}</button>
      <button class="btn" id="btnExportCsv">Export CSV ${isPro ? '' : '[Pro]'}</button>
      <button class="btn" id="btnLicense">${isPro ? 'License Status' : 'Activate Key'}</button>
    </div>
  </div>

  <div class="pro-banner" id="proBanner" style="display:${isPro ? 'none' : 'flex'};">
    <div id="proBannerText">
      <strong>100% Local (Zero Prompt Upload)</strong> · Free tier previews up to 20 rows; <strong>$9 First-10 Founding Price</strong> (69% off <del>$29</del> · Limited to first 10 buyers · One-Time forever) or <strong>$49 Team 5-Seats</strong> (50% off <del>$99</del> · First 5 teams) · Instant offline key · 30-day no-questions-asked refund.
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <button class="btn" id="btnBannerProDemo">🔍 Preview 120-Row Pro Report</button>
      <button class="btn" id="btnActivateKeyBanner">Activate License Key</button>
      <button class="btn btn-primary" id="btnUnlockPro">First-10: $9 One-Time (69% off $29)</button>
      <button class="btn" id="btnUnlockTeam">Team 5-Seats ($49 · 50% off $99)</button>
    </div>
  </div>

  <div class="kpi-grid" id="kpiGrid"></div>

  <div class="toolbar">
    <button class="btn btn-active" data-status="all">All</button>
    <button class="btn" data-status="regression">Regressions</button>
    <button class="btn" data-status="inconclusive">Inconclusive</button>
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

  <div class="locked-footer-card" id="lockedFooterCard">
    <div>
      <div class="locked-title" id="lockedFooterTitle"></div>
      <div class="locked-sub">
        <strong>$9 First-10 Founding Price</strong> (69% off <del>$29</del> · Limited to first 10 buyers · One-Time forever) or <strong>$49 Team 5-Seats</strong> (50% off <del>$99</del> · First 5 teams) · Instant offline key · 30-day no-questions-asked refund · 100% local (zero prompt upload)
      </div>
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <button class="btn" id="btnLockedProDemo">🔍 Preview 120-Row Pro Report</button>
      <button class="btn" id="btnLockedActivate">Activate License Key</button>
      <button class="btn btn-primary" id="btnLockedBuySolo">Unlock Solo Pro — $9 First-10</button>
      <button class="btn" id="btnLockedBuyTeam">Team 5-Seats ($49 · 50% off $99)</button>
    </div>
  </div>

  <div class="pager">
    <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
      <span id="pagerInfo">Page 1 / 1</span>
      <button class="btn" id="btnStarGithub" title="Support EvalDiff MIT Core on GitHub" style="opacity:0.85;">⭐ Star on GitHub</button>
    </div>
    <div style="display:flex; gap:8px;">
      <button class="btn" id="btnPrev">← Prev Page</button>
      <button class="btn" id="btnNext">Next Page →</button>
    </div>
  </div>

  <!-- Frosted-Glass Pro HTML Audit Report Preview Modal -->
  <div class="modal-backdrop" id="previewModal">
    <div class="modal">
      <div class="modal-head">
        <div>
          <strong style="font-size:16px;">Offline HTML Audit Report — Live Preview (Pro)</strong>
          <div style="font-size:12px;color:#94a3b8;margin-top:2px;">Self-contained single HTML file · Shareable in GitHub PRs &amp; Slack · 100% XSS-safe</div>
        </div>
        <button class="btn" id="btnCloseModal">Close</button>
      </div>
      <div id="previewModalKpis" class="kpi-grid"></div>
      <table class="preview-table">
        <thead>
          <tr><th>Case ID</th><th>Status</th><th>Score Δ</th><th>Latency Δ</th><th>Prompt</th></tr>
        </thead>
        <tbody id="previewModalVisibleRows"></tbody>
      </table>
      <div class="frosted-zone">
        <table class="preview-table frosted-blur">
          <tbody id="previewModalBlurredRows"></tbody>
        </table>
        <div class="frosted-overlay">
          <div style="font-size:15px;font-weight:700;color:#f8fafc;margin-bottom:6px;" id="previewModalUnlockMsg">
            Unlock Full Offline HTML &amp; CSV Audit Report + Unlimited Rows
          </div>
          <div style="font-size:12px;color:#cbd5e1;margin-bottom:12px;">
            $9 First-10 Founding Price (69% off <del>$29</del> · Limited to first 10 buyers · One-Time forever) or $49 Team 5-Seats (50% off <del>$99</del> · First 5 teams) · Instant offline key · 30-day no-questions-asked refund · 100% local (zero prompt upload).
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
            <button class="btn btn-primary" id="btnModalBuySolo">Unlock Solo Pro — $9 First-10</button>
            <button class="btn" id="btnModalProDemo">🔍 Preview 120-Row Pro Report</button>
            <button class="btn" id="btnModalBuyTeam">Team 5-Seats ($49 · 50% off $99)</button>
            <button class="btn" id="btnModalActivate">I Have a License Key</button>
          </div>
        </div>
      </div>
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
    document.getElementById('btnCiGate').addEventListener('click', () => {
      vscode.postMessage({ type: 'runCiGate' });
    });
    document.getElementById('btnUnlockPro').addEventListener('click', () => vscode.postMessage({ type: 'unlockPro', tier: 'solo' }));
    document.getElementById('btnUnlockTeam').addEventListener('click', () => vscode.postMessage({ type: 'unlockPro', tier: 'team' }));
    document.getElementById('btnBannerProDemo').addEventListener('click', () => vscode.postMessage({ type: 'openProDemo' }));
    document.getElementById('btnActivateKeyBanner').addEventListener('click', () => vscode.postMessage({ type: 'activateLicense' }));
    document.getElementById('btnLockedProDemo').addEventListener('click', () => vscode.postMessage({ type: 'openProDemo' }));
    document.getElementById('btnLockedBuySolo').addEventListener('click', () => vscode.postMessage({ type: 'unlockPro', tier: 'solo' }));
    document.getElementById('btnLockedBuyTeam').addEventListener('click', () => vscode.postMessage({ type: 'unlockPro', tier: 'team' }));
    document.getElementById('btnLockedActivate').addEventListener('click', () => vscode.postMessage({ type: 'activateLicense' }));
    document.getElementById('btnStarGithub').addEventListener('click', () => vscode.postMessage({ type: 'openGithubStar' }));
    document.getElementById('btnLicense').addEventListener('click', () => vscode.postMessage({ type: 'manageLicense' }));
    document.getElementById('btnExportHtml').addEventListener('click', () => vscode.postMessage({ type: 'exportReport', format: 'html' }));
    document.getElementById('btnExportCsv').addEventListener('click', () => vscode.postMessage({ type: 'exportReport', format: 'csv' }));

    document.getElementById('btnCloseModal').addEventListener('click', () => {
      document.getElementById('previewModal').classList.remove('open');
    });
    document.getElementById('btnModalBuySolo').addEventListener('click', () => vscode.postMessage({ type: 'unlockPro', tier: 'solo' }));
    document.getElementById('btnModalProDemo').addEventListener('click', () => vscode.postMessage({ type: 'openProDemo' }));
    document.getElementById('btnModalBuyTeam').addEventListener('click', () => vscode.postMessage({ type: 'unlockPro', tier: 'team' }));
    document.getElementById('btnModalActivate').addEventListener('click', () => {
      document.getElementById('previewModal').classList.remove('open');
      vscode.postMessage({ type: 'activateLicense' });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;

      if (msg.type === 'openReportPreview') {
        const s = msg.summary;
        const gate = msg.ciGate;
        document.getElementById('previewModalKpis').innerHTML = [
          { label: 'Total Dataset', val: s.totalAvailableCases + ' rows', cls: '' },
          { label: 'Total Regressions', val: (s.totalRegressionsAll ?? s.regressions), cls: 'neg' },
          { label: 'Avg Score Δ', val: s.avgScoreDelta !== null ? (s.avgScoreDelta > 0 ? '+' : '') + s.avgScoreDelta : 'N/A', cls: (s.avgScoreDelta || 0) < 0 ? 'neg' : 'pos' },
          { label: 'CI Gate Status', val: gate ? gate.status : 'READY', cls: gate && !gate.passed ? 'neg' : 'pos' }
        ].map(k => '<div class="kpi"><div class="kpi-label">' + k.label + '</div><div class="kpi-val ' + k.cls + '">' + esc(k.val) + '</div></div>').join('');

        const rows = msg.previewCases || [];
        const renderRow = (c) =>
          '<tr><td><code>' + esc(c.id) + '</code></td><td><span class="badge badge-' + esc(c.status) + '">' + esc(c.status.toUpperCase()) + '</span></td><td>' +
          (c.scoreDelta !== null ? (c.scoreDelta > 0 ? '+' : '') + c.scoreDelta : 'N/A') + '</td><td>' +
          (c.latencyDeltaMs !== null ? (c.latencyDeltaMs > 0 ? '+' : '') + c.latencyDeltaMs + 'ms' : 'N/A') + '</td><td>' +
          esc((c.prompt || '').slice(0, 72)) + '</td></tr>';

        document.getElementById('previewModalVisibleRows').innerHTML = rows.slice(0, 2).map(renderRow).join('');
        const blurSource = rows.slice(2, 5).length ? rows.slice(2, 5) : rows.slice(0, 3);
        document.getElementById('previewModalBlurredRows').innerHTML = blurSource.map(renderRow).join('');
        document.getElementById('previewModalUnlockMsg').textContent =
          'Export all ' + s.totalAvailableCases + ' rows to standalone Offline ' + (msg.format || 'HTML').toUpperCase() + ' Audit Report';
        document.getElementById('previewModal').classList.add('open');
        return;
      }

      if (msg.type !== 'pageData') return;

      const s = msg.summary;
      const gate = msg.ciGate;
      document.getElementById('filesSubtitle').textContent =
        'Baseline: ' + s.baselineFile + '  vs  Candidate: ' + s.candidateFile + '  (100% Local Read-Only Streaming)';

      const lockedCard = document.getElementById('lockedFooterCard');
      if (s.freeTierCapped) {
        const hiddenParts = [];
        if ((s.hiddenRegressionsCount || 0) > 0) {
          hiddenParts.push('<span class="neg">' + s.hiddenRegressionsCount + ' regressions hidden below row ' + s.totalCases + '</span>');
        }
        if ((s.hiddenInconclusiveCount || 0) > 0) {
          hiddenParts.push(s.hiddenInconclusiveCount + ' inconclusive hidden');
        }
        if ((s.hiddenRemovedCount || 0) > 0) {
          hiddenParts.push('<span class="warn">' + s.hiddenRemovedCount + ' missing hidden</span>');
        }
        const hiddenSummaryMsg = hiddenParts.length > 0
          ? ' · ' + hiddenParts.join(' · ') + ' (across ' + s.hiddenCasesCount + ' remaining rows)'
          : ' · ' + s.hiddenCasesCount + ' additional rows hidden below row ' + s.totalCases;
        document.getElementById('proBannerText').innerHTML =
          '<strong>Showing ' + s.totalCases + ' of ' + s.totalAvailableCases + ' rows</strong>' + hiddenSummaryMsg +
          ' — Unlock $9 First-10 Founding Price (69% off $29 · Limited to first 10 buyers · One-Time forever).';
        document.getElementById('lockedFooterTitle').innerHTML =
          'Showing ' + s.totalCases + ' of ' + s.totalAvailableCases + ' rows' + hiddenSummaryMsg;
        lockedCard.style.display = 'flex';
      } else {
        lockedCard.style.display = 'none';
      }

      const fmtPct = (v) => ((v || 0) * 100).toFixed(1) + '%';
      const fmtSigned = (v, unit) => v === null || v === undefined ? 'N/A' : (v > 0 ? '+' : '') + v + (unit || '');

      document.getElementById('kpiGrid').innerHTML = [
        { label: 'Rows Shown / Total', val: s.totalCases + (s.freeTierCapped ? ' / ' + s.totalAvailableCases : ''), cls: '' },
        { label: 'Regressions', val: s.regressions + (s.hiddenRegressionsCount ? ' (+' + s.hiddenRegressionsCount + ' hidden)' : ' (' + fmtPct(s.regressionRate) + ')'), cls: (s.regressions + (s.hiddenRegressionsCount || 0)) > 0 ? 'neg' : 'pos' },
        { label: 'Improvements', val: s.improvements + ' (' + fmtPct(s.winRate) + ')', cls: 'pos' },
        { label: 'Avg Score Δ', val: fmtSigned(s.avgScoreDelta, ''), cls: (s.avgScoreDelta || 0) < 0 ? 'neg' : 'pos' },
        { label: 'Avg Latency Δ', val: fmtSigned(s.avgLatencyDeltaMs, ' ms'), cls: (s.avgLatencyDeltaMs || 0) > 0 ? 'warn' : 'pos' },
        { label: 'CI Gate', val: gate ? gate.status : 'N/A', cls: gate && !gate.passed ? 'neg' : 'pos' }
      ].map(k => '<div class="kpi"><div class="kpi-label">' + k.label + '</div><div class="kpi-val ' + k.cls + '">' + esc(k.val) + '</div></div>').join('');

      const p = msg.pageData;
      state.page = p.page;
      state.totalPages = p.totalPages;
      document.getElementById('pagerInfo').textContent =
        'Page ' + p.page + ' of ' + p.totalPages + ' (' + p.totalFiltered + ' matching rows · ' + p.pageSize + '/page)';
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
  <h2>Read-Only JSONL Inspector — ${escapeHtml(parsed.fileName)}</h2>
  <div class="meta">Valid rows: ${parsed.validCount} · Malformed lines: ${parsed.malformedCount} · Truncated: ${parsed.truncated ? escapeHtml(parsed.truncationReason) : 'No'}</div>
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
      if (!picked) return;
      await openDiffWorkbench(context, picked[0], picked[1], 'EvalDiff');
    } catch (err) {
      vscode.window.showErrorMessage(`EvalDiff Error: ${err.message}`);
    }
  });

  const sampleDemoCmd = vscode.commands.registerCommand('evaldiff.openSampleDemo', async () => {
    try {
      const demoBase = path.join(context.extensionPath, 'samples', 'demo_65_baseline.jsonl');
      const demoCand = path.join(context.extensionPath, 'samples', 'demo_65_candidate.jsonl');
      if (!fs.existsSync(demoBase) || !fs.existsSync(demoCand)) {
        vscode.window.showErrorMessage('EvalDiff sample demo files not found in extension package.');
        return;
      }
      await openDiffWorkbench(context, demoBase, demoCand, 'EvalDiff Demo');
    } catch (err) {
      vscode.window.showErrorMessage(`EvalDiff Demo Error: ${err.message}`);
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
        if (!picked || picked.length === 0) return;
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
        if (msg.type !== 'singlePage' || !recordsRef) return;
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
  const ciGateCmd = vscode.commands.registerCommand('evaldiff.runCiGate', () =>
    runCiGateFlow(context)
  );
  const activateCmd = vscode.commands.registerCommand('evaldiff.activateLicense', () =>
    activateLicenseFlow(context)
  );
  const manageCmd = vscode.commands.registerCommand('evaldiff.manageLicense', () =>
    manageLicenseFlow(context)
  );

  context.subscriptions.push(
    compareCmd,
    sampleDemoCmd,
    inspectCmd,
    exportCmd,
    ciGateCmd,
    activateCmd,
    manageCmd
  );
}

function deactivate() {
  activeSession = null;
}

module.exports = {
  activate,
  deactivate
};
