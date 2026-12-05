#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
  compareEvalFiles,
  evaluateCiGate,
  generateHtmlReport
} = require('../src/diffEngine');

function parseArgs(argv) {
  const args = {
    baseline: null,
    candidate: null,
    maxRegressions: 0,
    maxScoreDrop: 0.02,
    jsonOut: null,
    htmlOut: null,
    help: false
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--max-regressions' && argv[i + 1] !== undefined) {
      args.maxRegressions = Number(argv[++i]);
    } else if (token === '--max-score-drop' && argv[i + 1] !== undefined) {
      args.maxScoreDrop = Number(argv[++i]);
    } else if (token === '--json-out' && argv[i + 1] !== undefined) {
      args.jsonOut = argv[++i];
    } else if (token === '--html-out' && argv[i + 1] !== undefined) {
      args.htmlOut = argv[++i];
    } else if (!token.startsWith('-')) {
      positional.push(token);
    }
  }
  args.baseline = positional[0] || null;
  args.candidate = positional[1] || null;
  return args;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.baseline || !opts.candidate) {
    console.log(
      [
        'EvalDiff CI Regression Gate (Zero Dependencies · 100% Local)',
        '',
        'Usage:',
        '  node bin/evaldiff-gate.js <baseline.jsonl> <candidate.jsonl> [options]',
        '',
        'Options:',
        '  --max-regressions <n>    Max allowed regressions before exit 1 (default: 0)',
        '  --max-score-drop <num>   Max allowed negative avg score delta (default: 0.02)',
        '  --json-out <file>        Write standardized JSON gate report',
        '  --html-out <file>        Write standalone offline HTML audit report',
        '  -h, --help               Show this help'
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
    maxScoreDrop: opts.maxScoreDrop
  });

  if (opts.jsonOut) {
    fs.writeFileSync(path.resolve(opts.jsonOut), JSON.stringify(gate, null, 2), 'utf8');
  }
  if (opts.htmlOut) {
    const html = generateHtmlReport(diffResult, {}, { ciGate: gate });
    fs.writeFileSync(path.resolve(opts.htmlOut), html, 'utf8');
  }

  console.log(JSON.stringify(gate, null, 2));
  process.exit(gate.passed ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[EvalDiff CI Gate Error] ${err.message}`);
    process.exit(2);
  });
}

module.exports = { parseArgs };
