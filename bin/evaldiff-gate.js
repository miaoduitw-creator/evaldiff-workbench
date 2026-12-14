#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
  CLI_HTML_PREVIEW_UPGRADE_NOTICE,
  compareEvalFiles,
  evaluateCiGate,
  formatMissingIdsPreview,
  generateHtmlReport,
  generatePrCommentMarkdown
} = require('../src/diffEngine');
const { isCliProLicensed } = require('../src/licenseManager');

const FREE_HTML_PREVIEW_LIMIT = 10;

function parseArgs(argv) {
  const args = {
    baseline: null,
    candidate: null,
    maxRegressions: 0,
    maxScoreDrop: 0.02,
    maxRemoved: null,
    json: false,
    jsonOut: null,
    htmlReport: null,
    prComment: null,
    help: false
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--json') {
      args.json = true;
    } else if (token === '--max-regressions' && argv[i + 1] !== undefined) {
      args.maxRegressions = Number(argv[++i]);
    } else if (token === '--max-score-drop' && argv[i + 1] !== undefined) {
      args.maxScoreDrop = Number(argv[++i]);
    } else if (token === '--max-removed' && argv[i + 1] !== undefined) {
      args.maxRemoved = Number(argv[++i]);
    } else if (token === '--json-out' && argv[i + 1] !== undefined) {
      args.jsonOut = argv[++i];
    } else if ((token === '--html-report' || token === '--html-out') && argv[i + 1] !== undefined) {
      args.htmlReport = argv[++i];
    } else if (token === '--pr-comment' && argv[i + 1] !== undefined) {
      args.prComment = argv[++i];
    } else if (!token.startsWith('-')) {
      positional.push(token);
    }
  }
  args.baseline = positional[0] || null;
  args.candidate = positional[1] || null;
  return args;
}

function formatHumanReport(diffResult, gate, htmlInfo, prCommentPath) {
  const s = diffResult.summary;
  const incPart = (gate.inconclusiveCount || 0) > 0 ? ` | ${gate.inconclusiveCount} inconclusive` : '';
  const lines = [
    `EvalDiff CI Regression Gate [${gate.status}]`,
    `Files: ${s.baselineFile} -> ${s.candidateFile}`,
    `Cases: ${s.totalAvailableCases} total | ${s.matchedCases} matched | ${gate.metrics.regressions} regressions | ${gate.metrics.improvements} improvements${incPart} | ${gate.removedCount} removed`,
    `Avg Score Delta: ${s.avgScoreDelta !== null ? (s.avgScoreDelta > 0 ? '+' : '') + s.avgScoreDelta : 'N/A'} | Avg Latency Delta: ${s.avgLatencyDeltaMs !== null ? (s.avgLatencyDeltaMs > 0 ? '+' : '') + s.avgLatencyDeltaMs + 'ms' : 'N/A'}`
  ];

  if ((gate.inconclusiveCount || 0) > 0) {
    const shownInc = (gate.inconclusiveCaseIds || []).slice(0, 20).join(', ');
    const restInc = (gate.inconclusiveCaseIds || []).length - 20;
    lines.push(
      restInc > 0
        ? `Inconclusive case IDs (${gate.inconclusiveCount}): ${shownInc} ... and ${restInc} more`
        : `Inconclusive case IDs (${gate.inconclusiveCount}): ${shownInc}`
    );
  }

  if (gate.removedCount > 0) {
    lines.push(formatMissingIdsPreview(gate.missingCaseIds, 20));
  }

  for (const w of gate.warnings || []) {
    lines.push(`WARN: ${w}`);
  }

  if (htmlInfo) {
    if (htmlInfo.mode === 'pro-full') {
      lines.push(`HTML Audit Report (${htmlInfo.tier}, ${htmlInfo.renderedCases} cases): ${htmlInfo.path}`);
    } else {
      lines.push(`HTML Audit Report (Free preview, ${htmlInfo.renderedCases} of ${htmlInfo.totalCases} cases): ${htmlInfo.path}`);
      lines.push(CLI_HTML_PREVIEW_UPGRADE_NOTICE);
    }
  }

  if (prCommentPath) {
    lines.push(`PR Comment Markdown (privacy-safe): ${prCommentPath}`);
  }

  if (!gate.passed) {
    for (const f of gate.failures) {
      lines.push(`FAIL: ${f}`);
    }
  } else {
    lines.push(gate.summaryLabel);
  }

  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.baseline || !opts.candidate) {
    console.log(
      [
        'EvalDiff CI Regression Gate v0.5.1 (Zero Dependencies · 100% Local)',
        '',
        'Usage:',
        '  npx evaldiff-gate <baseline.jsonl> <candidate.jsonl> [options]',
        '  node bin/evaldiff-gate.js <baseline.jsonl> <candidate.jsonl> [options]',
        '',
        'Options:',
        '  --max-regressions <n>       Max allowed regressions before exit 1 (default: 0)',
        '  --max-score-drop <num>      Max allowed negative avg score delta (default: 0.02)',
        '  --max-removed <n>           Max allowed missing baseline cases (e.g. --max-removed 0)',
        '  --pr-comment <file.md|->    Write privacy-safe concise PR comment Markdown (no raw prompts/outputs;',
        '                              use "-" to print directly to stdout for gh pr comment --body-file -)',
        '  --html-report <file.html>   Generate standalone offline interactive HTML audit report',
        '                              (Free: 10-case preview; Pro via EVALDIFF_LICENSE_KEY: unlimited)',
        '  --json                      Print machine-readable JSON (includes removedCount & missingCaseIds)',
        '  --json-out <file>           Write standardized JSON gate report',
        '  -h, --help                  Show this help'
      ].join('\n')
    );
    process.exit(opts.help ? 0 : 2);
  }

  const diffResult = await compareEvalFiles(
    path.resolve(opts.baseline),
    path.resolve(opts.candidate),
    { maxCases: Infinity }
  );

  const gate = evaluateCiGate(diffResult, {
    maxRegressions: opts.maxRegressions,
    maxScoreDrop: opts.maxScoreDrop,
    maxRemoved: opts.maxRemoved
  });

  let htmlInfo = null;
  if (opts.htmlReport) {
    const cliLic = isCliProLicensed(process.env);
    const outPath = path.resolve(opts.htmlReport);
    const isPro = cliLic.isPro;
    const html = generateHtmlReport(diffResult, {}, {
      ciGate: gate,
      previewLimit: isPro ? null : FREE_HTML_PREVIEW_LIMIT
    });
    fs.writeFileSync(outPath, html, 'utf8');
    const totalCases = diffResult.cases.length;
    htmlInfo = {
      path: outPath,
      mode: isPro ? 'pro-full' : 'free-preview',
      tier: cliLic.tier,
      totalCases,
      renderedCases: isPro ? totalCases : Math.min(FREE_HTML_PREVIEW_LIMIT, totalCases),
      upgradeNotice: isPro ? null : CLI_HTML_PREVIEW_UPGRADE_NOTICE
    };
    gate.htmlReport = htmlInfo;
  }

  let prCommentOutPath = null;
  let prCommentMd = null;
  if (opts.prComment) {
    prCommentMd = generatePrCommentMarkdown(diffResult, gate);
    if (opts.prComment !== '-') {
      prCommentOutPath = path.resolve(opts.prComment);
      fs.writeFileSync(prCommentOutPath, prCommentMd + '\n', 'utf8');
      gate.prComment = { path: prCommentOutPath };
    } else {
      gate.prComment = { path: '-', markdown: prCommentMd };
    }
  }

  if (opts.jsonOut) {
    fs.writeFileSync(path.resolve(opts.jsonOut), JSON.stringify(gate, null, 2), 'utf8');
  }

  if (opts.json) {
    console.log(JSON.stringify(gate, null, 2));
  } else if (opts.prComment === '-') {
    console.log(prCommentMd);
  } else {
    console.log(formatHumanReport(diffResult, gate, htmlInfo, prCommentOutPath));
  }

  process.exit(gate.passed ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[EvalDiff CI Gate Error] ${err.message}`);
    process.exit(2);
  });
}

module.exports = { parseArgs, formatHumanReport, FREE_HTML_PREVIEW_LIMIT };
