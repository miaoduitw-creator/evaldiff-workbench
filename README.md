# EvalDiff — JSONL, Promptfoo & LLM Eval Diff

[![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/miaodui.evaldiff-workbench?label=VS%20Code%20Marketplace&color=007acc)](https://marketplace.visualstudio.com/items?itemName=miaodui.evaldiff-workbench)
[![Open VSX Version](https://img.shields.io/open-vsx/v/miaodui/evaldiff-workbench?label=Open%20VSX&color=0ea5e9)](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
[![Open VSX Downloads](https://img.shields.io/open-vsx/dt/miaodui/evaldiff-workbench?label=Open%20VSX%20Installs&color=22c55e)](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
[![npm evaldiff-gate](https://img.shields.io/npm/v/evaldiff-gate?label=npm%20evaldiff-gate&color=cb3837)](https://www.npmjs.com/package/evaldiff-gate)
[![GitHub Actions Marketplace](https://img.shields.io/badge/GitHub%20Action-v0.5.1-2088ff?logo=githubactions&logoColor=white)](#1-step-github-actions-ci-gate-zero-dependencies)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Deps-0-brightgreen.svg)](./package.json)

> **Trusted by 1,080+ AI Engineers (1,080+ installs on Open VSX · Now Live on Microsoft VS Code Marketplace & npm). Spot LLM eval regressions in seconds — 100% locally inside VS Code, Cursor, Windsurf, Kiro, Trae, Antigravity, VSCodium, or CI via `npx evaldiff-gate`. Strictly Read-Only. Anti-OOM Streaming. Zero Prompt Uploads.**

![EvalDiff IDE Regression Workbench](media/evaldiff-ide-diff.png)

- **5-Second Zero-Upload Browser Sandbox:** [https://evaldiff.miaodui.workers.dev/](https://evaldiff.miaodui.workers.dev/)
- **🔍 Live 120-Row Pro HTML Report Demo:** [https://evaldiff.miaodui.workers.dev/pro-report-demo.html](https://evaldiff.miaodui.workers.dev/pro-report-demo.html)

---

## Migrating Off OpenAI Hosted Evals (Sunset Nov 30, 2026)?

With **OpenAI Hosted Evals sunset on November 30, 2026**, teams running Promptfoo, **Langfuse**, **Arize Phoenix**, Inspect AI, DeepEval, `lm-evaluation-harness`, or custom Python harnesses need a fast, zero-cloud way to compare baseline vs. candidate `.jsonl` runs without uploading sensitive prompts to another SaaS dashboard.

**EvalDiff (`v0.5.1`)** runs **100% locally** inside your editor, streams 50MB–200MB files safely without OOM crashes, and ships a zero-dependency CI Regression Gate — available as a **1-step GitHub Action** (`uses: miaoduitw-creator/evaldiff-workbench@v0.5.1`) or via `npx evaldiff-gate` (`--max-removed 0` + privacy-safe `--pr-comment` + dedicated **`inconclusive`** tri-state bucket + `--html-report` standalone interactive HTML audit reports).

---

## 1-Step GitHub Actions CI Gate (Zero Dependencies)

Drop `miaoduitw-creator/evaldiff-workbench@v0.5.1` directly into any Pull Request workflow — zero `npm install`, millisecond cold start, automatic **GitHub Step Summary** Markdown table, privacy-safe PR comment output (zero raw prompts/outputs leaked), and optional standalone HTML audit artifact:

```yaml
name: LLM Eval Regression Gate
on: [pull_request]

jobs:
  eval-gate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Run EvalDiff CI Gate
        id: evaldiff
        uses: miaoduitw-creator/evaldiff-workbench@v0.5.1
        with:
          baseline: evals/baseline.jsonl
          candidate: evals/candidate.jsonl
          max-regressions: '0'
          max-removed: '0'
          pr-comment-file: evaldiff-pr-comment.md
          html-report: evaldiff-audit.html
          # Optional Pro key for unlimited HTML report rows (never printed to stdout):
          license-key: ${{ secrets.EVALDIFF_LICENSE_KEY }}
      - name: Upload Offline HTML Audit Report
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: evaldiff-audit-report
          path: ${{ steps.evaldiff.outputs.html-report }}
```

![EvalDiff Offline HTML Regression Audit Report](media/evaldiff-html-report.png)

---

## Quick Install (VS Code · Cursor / Windsurf · CI / npm)

1. **VS Code (Microsoft Marketplace):**
   [Install One-Click on Microsoft VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=miaodui.evaldiff-workbench) — or in VS Code Quick Open (`Ctrl+P` / `Cmd+P`):
   ```text
   ext install miaodui.evaldiff-workbench
   ```
2. **Cursor / Windsurf / Kiro / Trae / Antigravity / VSCodium (Open VSX — 1,080+ installs):**
   [Install One-Click on Open VSX](https://open-vsx.org/extension/miaodui/evaldiff-workbench) (Verified Publisher `miaodui`):
   ```bash
   cursor --install-extension miaodui.evaldiff-workbench
   # or Windsurf / VSCodium:
   codium --install-extension miaodui.evaldiff-workbench
   ```
3. **CI / CLI (`npm` — Zero Dependencies):**
   [View `evaldiff-gate` on npm](https://www.npmjs.com/package/evaldiff-gate):
   ```bash
   npx evaldiff-gate baseline.jsonl candidate.jsonl --pr-comment -
   ```

---

## Try It in 3 Seconds (Built-in 65-Row Demo — Zero Setup)

No `.jsonl` files handy right now?
1. Press `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS).
2. Run **`EvalDiff: Open Built-in Sample Diff Demo`**.
3. Immediately inspect regressions (`-0.80` broken JSON fence, `-0.50` SQL drift, latency spikes), test Pass/Fail review, copy a free Markdown PR Badge, and preview the Pro Offline HTML Audit Report.

Or right-click any two `.jsonl` files in Explorer → **`EvalDiff: Compare Two Eval JSONL Files (Baseline vs Candidate)`**.

---

## Free (MIT) vs. Pro (One-Time License — No Subscription)

| Feature | Free (MIT Core) | Pro (`$9` First-10 Founding ~~`$29`~~ · `$49` Team 5-Seats ~~`$99`~~) |
|---|:---:|:---:|
| Single-file `.jsonl` Read-Only Inspector | Unlimited | Unlimited |
| Side-by-Side Diff (Baseline vs. Candidate) | Up to 20 rows + Hidden Regressions Count | **Unlimited Dataset** (200MB Anti-OOM Streaming) |
| Regression Filter, `Inconclusive` Bucket, Pass/Fail & Copy PR Badge | Included | Included |
| Malformed JSON Line Diagnostics | Included | Included |
| **CLI `--html-report` & Offline HTML/CSV Audit Report** | 10-case Preview | **Full Unlimited Interactive HTML/CSV Export** |
| **Zero-Dependency CI Gate (`npx evaldiff-gate`, `--max-removed 0` & `--pr-comment`)** | Included | **Full Dataset + Unlimited HTML Artifact** |

- **First-10 Founding Price — Solo Pro `US$ 9` One-Time** (**69% off** ~~`$29`~~ · Limited to first 10 buyers · One-Time forever)
- **Team 5-Seats — `US$ 49` One-Time** (**50% off** ~~`$99`~~ · First 5 teams · 15 devices · commercial VAT invoice via Polar.sh MoR)
- **Instant offline key · 30-day no-questions-asked refund · 100% local (zero prompt upload)**
- **View Pricing & Instant Checkout:** [https://evaldiff.miaodui.workers.dev/#pricing](https://evaldiff.miaodui.workers.dev/#pricing)

### Honest Privacy & Offline License Transparency
- **100% local JSONL processing (zero prompt uploads)**: Parsing, diffing, Pass/Fail tagging, and report export make **zero network requests**. Source `.jsonl` files are opened strictly read-only (`fs.createReadStream`).
- **One-time online activation, then offline**: When you explicitly run **`EvalDiff: Activate Pro License Key`**, EvalDiff validates your Polar key once against `api.polar.sh` and caches it locally in VS Code `globalState`. Normal daily usage stays 100% offline with zero background telemetry.

---

## Zero-Dependency CI Regression Gate (`--max-removed 0` + `--pr-comment` + `--html-report`)

Enforce regression, score-drop, and **missing/truncated case** thresholds directly in GitHub Actions or GitLab CI with zero `npm install` — post a **privacy-safe concise PR comment** (zero raw prompts/outputs leaked, with dedicated **`inconclusive`** bucket so skipped/abstained judges never pollute pass rate or trigger false regressions!) and upload a standalone interactive HTML audit report:

```bash
# One-line zero-dependency CI Gate via npx (or node bin/evaldiff-gate.js)
npx evaldiff-gate baseline.jsonl candidate.jsonl \
  --max-regressions 0 \
  --max-score-drop 0.02 \
  --max-removed 0 \
  --pr-comment evaldiff-pr-comment.md \
  --html-report evaldiff-audit.html

# Or pipe directly into GitHub CLI (stdout mode via "-"):
npx evaldiff-gate baseline.jsonl candidate.jsonl --max-removed 0 --pr-comment - | gh pr comment --body-file -
```

Example `--pr-comment` output (exposes a flat-average regression, separates `inconclusive` verdicts, extracts judge/Langfuse `scores[].comment`, lists missing case IDs, and never leaks raw `input`/`output` text):

```markdown
**EvalDiff CI Gate [FAIL]** — **1 regression · 1 missing case · 1 improvement · 1 inconclusive** (avg score delta: 0.00)

- **Top regression:** `clip-001` (`1 → 0`, `-1`) — "the 30s rule dropped a hook i'd post at 27s."
- **Inconclusive:** `clip-004` — "Judge timed out before returning a verdict."
- **Missing case IDs (1):** `clip-002`
- **Gate check failed:** Regressions (1) exceeded max allowed (0); removed cases (1) exceeded --max-removed (0)

Full input/output diff stays local or inside access-controlled CI artifacts via `--html-report`.

_Diffed 100% locally with [EvalDiff](https://evaldiff.miaodui.workers.dev/)_
```

---

## Framework Guides

- [OpenAI Evals JSONL Viewer & Local Regression Diff](https://evaldiff.miaodui.workers.dev/openai-evals-jsonl-viewer)
- [Promptfoo JSONL Regression Diff — Local IDE Workbench](https://evaldiff.miaodui.workers.dev/promptfoo-regression-diff)
- [100% Offline Local Alternative to LangSmith](https://evaldiff.miaodui.workers.dev/langsmith-offline-alternative)
- [Inspect AI Eval JSONL Viewer & Local Regression Diff](https://evaldiff.miaodui.workers.dev/inspect-ai-log-viewer)
- [lm-evaluation-harness JSONL Diff (Q4 vs Q8 Quantizations)](https://evaldiff.miaodui.workers.dev/lm-eval-harness-diff)
- [How to Diff LLM Eval JSONL Files Inside Cursor IDE](https://evaldiff.miaodui.workers.dev/cursor-ai-eval-workflow)

## Changelog & Legal
- Full release history: [CHANGELOG.md](./CHANGELOG.md)
- MIT License ([LICENSE](./LICENSE)) · [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt)
- Privacy Policy, 30-Day Refund Policy & EULA: [https://evaldiff.miaodui.workers.dev/#privacy](https://evaldiff.miaodui.workers.dev/#privacy)
