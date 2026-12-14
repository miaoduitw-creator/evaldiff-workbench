#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function sanitizeOutputValue(val) {
  return String(val === undefined || val === null ? '' : val).replace(/[\r\n]+/g, ' ').trim();
}

function appendGithubOutput(outputPath, entries) {
  if (!outputPath) {
    return;
  }
  const lines = Object.entries(entries).map(([k, v]) => `${k}=${sanitizeOutputValue(v)}`);
  fs.appendFileSync(outputPath, lines.join('\n') + '\n', 'utf8');
}

function appendStepSummary(summaryPath, markdown) {
  if (!summaryPath || !markdown) {
    return;
  }
  fs.appendFileSync(summaryPath, markdown.trimEnd() + '\n\n', 'utf8');
}

function main() {
  const baseline = (process.env.INPUT_BASELINE || '').trim();
  const candidate = (process.env.INPUT_CANDIDATE || '').trim();
  const maxRegressions = (process.env.INPUT_MAX_REGRESSIONS || '').trim();
  const maxRemoved = (process.env.INPUT_MAX_REMOVED || '').trim();
  const maxScoreDrop = (process.env.INPUT_MAX_SCORE_DROP || '').trim();
  const prCommentFile = (process.env.INPUT_PR_COMMENT_FILE || '').trim();
  const htmlReport = (process.env.INPUT_HTML_REPORT || '').trim();
  const licenseKey = (process.env.EVALDIFF_LICENSE_KEY || '').trim();

  if (!baseline || !candidate) {
    console.error('[EvalDiff Action Error] Both "baseline" and "candidate" inputs are required.');
    process.exit(2);
  }

  const gateScript = path.join(__dirname, 'evaldiff-gate.js');
  const args = [gateScript, baseline, candidate, '--json'];

  if (maxRegressions !== '') {
    args.push('--max-regressions', maxRegressions);
  }
  if (maxRemoved !== '') {
    args.push('--max-removed', maxRemoved);
  }
  if (maxScoreDrop !== '') {
    args.push('--max-score-drop', maxScoreDrop);
  }
  if (prCommentFile !== '') {
    args.push('--pr-comment', prCommentFile);
  } else {
    args.push('--pr-comment', '-');
  }
  if (htmlReport !== '') {
    args.push('--html-report', htmlReport);
  }

  const childEnv = { ...process.env };
  if (licenseKey) {
    childEnv.EVALDIFF_LICENSE_KEY = licenseKey;
  } else {
    delete childEnv.EVALDIFF_LICENSE_KEY;
  }

  const res = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: childEnv
  });

  if (res.error) {
    console.error(`[EvalDiff Action Error] Failed to execute evaldiff-gate: ${res.error.message}`);
    process.exit(2);
  }

  if (res.stderr && res.stderr.trim()) {
    console.error(res.stderr.trim());
  }

  let gate;
  try {
    gate = JSON.parse((res.stdout || '').trim());
  } catch (err) {
    console.error(`[EvalDiff Action Error] Unable to parse gate JSON output: ${err.message}`);
    process.exit(res.status || 2);
  }

  let summaryMd = '';
  if (prCommentFile !== '' && fs.existsSync(prCommentFile)) {
    summaryMd = fs.readFileSync(prCommentFile, 'utf8');
  } else if (gate.prComment && typeof gate.prComment.markdown === 'string') {
    summaryMd = gate.prComment.markdown;
  }

  const regressions = gate.regressedCount ?? (gate.metrics ? gate.metrics.regressions : 0) ?? 0;
  const missingCases = gate.removedCount ?? (gate.metrics ? gate.metrics.removedCount : 0) ?? 0;
  const inconclusive = gate.inconclusiveCount ?? (gate.metrics ? gate.metrics.inconclusiveCount : 0) ?? 0;
  const improvements = gate.improvedCount ?? (gate.metrics ? gate.metrics.improvements : 0) ?? 0;

  appendGithubOutput(process.env.GITHUB_OUTPUT, {
    passed: gate.passed ? 'true' : 'false',
    regressions,
    'missing-cases': missingCases,
    inconclusive,
    improvements,
    'pr-comment-file': prCommentFile !== '' ? prCommentFile : '',
    'html-report': htmlReport !== '' ? htmlReport : ''
  });

  appendStepSummary(process.env.GITHUB_STEP_SUMMARY, summaryMd);

  if (summaryMd) {
    console.log(summaryMd.trimEnd());
  } else {
    console.log(gate.summaryLabel || `EvalDiff CI Gate [${gate.status}]`);
  }

  process.exit(typeof res.status === 'number' ? res.status : (gate.passed ? 0 : 1));
}

if (require.main === module) {
  main();
}
