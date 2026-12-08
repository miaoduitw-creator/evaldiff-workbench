# EvalDiff — JSONL, Promptfoo & LLM Eval Diff

[![Open VSX Version](https://img.shields.io/open-vsx/v/miaodui/evaldiff-workbench?label=Open%20VSX&color=0ea5e9)](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
[![Open VSX Downloads](https://img.shields.io/open-vsx/dt/miaodui/evaldiff-workbench?label=Installs&color=22c55e)](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Deps-0-brightgreen.svg)](./package.json)

> **Spot LLM eval regressions in seconds — 100% locally inside Cursor, Windsurf, Kiro, Trae, Antigravity, VSCodium, and VS Code. Strictly Read-Only. Anti-OOM Streaming. Zero Prompt Uploads.**

![EvalDiff IDE Regression Workbench](media/evaldiff-ide-diff.png)

**Official Website & Live Browser Preview:** [https://evaldiff.miaodui.workers.dev/](https://evaldiff.miaodui.workers.dev/)

---

## Migrating Off OpenAI Hosted Evals (Sunset Nov 30, 2026)?

With **OpenAI Hosted Evals sunset on November 30, 2026**, teams running Promptfoo, Inspect AI, DeepEval, `lm-evaluation-harness`, or custom Python harnesses need a fast, zero-cloud way to compare baseline vs. candidate `.jsonl` runs without uploading sensitive prompts to another SaaS dashboard.

**EvalDiff (`v0.4.1`)** runs **100% locally** inside your editor, auto-detects OpenAI Evals, Promptfoo, **Langfuse**, Inspect AI, DeepEval, and `lm-evaluation-harness` JSONL exports, streams 50MB–200MB files safely without OOM crashes, and ships a zero-dependency CI Regression Gate (`--max-removed 0` + privacy-safe `--pr-comment` + `--html-report` standalone interactive HTML reports).

![EvalDiff Offline HTML Regression Audit Report](media/evaldiff-html-report.png)

---

## Works Natively Across Modern AI IDEs

- **Cursor / Windsurf / Kiro / Trae / Antigravity / VSCodium** (Verified Publisher `miaodui` on Open VSX):
  [Install One-Click on Open VSX](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
- **Official VS Code** (Direct `.vsix` install):
  [Download latest `.vsix` from GitHub Releases](https://github.com/miaoduitw-creator/evaldiff-workbench/releases)
- **CLI Quick Install**:
  ```bash
  cursor --install-extension miaodui.evaldiff-workbench
  # or Windsurf / VSCodium:
  codium --install-extension miaodui.evaldiff-workbench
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

| Feature | Free (MIT Core) | Pro (Founding 20: `$19` One-Time ~~`$29`~~ · `$99` Team 5-Seat) |
|---|:---:|:---:|
| Single-file `.jsonl` Read-Only Inspector | Unlimited | Unlimited |
| Side-by-Side Diff (Baseline vs. Candidate) | Up to 50 rows + Hidden Regressions Count | **Unlimited Dataset** (200MB Anti-OOM Streaming) |
| Regression Filter, Search, Pass/Fail & Copy PR Badge | Included | Included |
| Malformed JSON Line Diagnostics | Included | Included |
| **CLI `--html-report` & Offline HTML/CSV Audit Report** | 10-case Preview | **Full Unlimited Interactive HTML/CSV Export** |
| **Zero-Dependency CI Regression Gate (`--max-removed 0`)** | Included | **Full Dataset + Unlimited HTML Artifact** |

- **Founding 20 Early Adopter — Solo Pro `US$ 19` One-Time** (was ~~`$29`~~ · `$10` early-adopter discount auto-applied at checkout · reverts to `$29` after first 20 seats · No Subscription · 3 Devices):
  [Buy on Polar.sh](https://buy.polar.sh/polar_cl_KDDZ0gOu4Xi6FjVuTavYJZ7HgQAhRg9jvgQ0q0JuDOA)
- **Unlock Team 5-Seat Pack — `US$ 99` One-Time** (15 Devices · Commercial VAT Invoice via Polar.sh MoR):
  [Buy on Polar.sh](https://buy.polar.sh/polar_cl_uUPsvBiUjHmivEgpWxkLxgcH95bSl0WfzXBtY2sIFCx)
- **30-Day No-Questions-Asked Refund** · Instant license key emailed in ~10 seconds via Polar.sh.

### Honest Privacy & Offline License Transparency
- **100% local JSONL processing (zero prompt uploads)**: Parsing, diffing, Pass/Fail tagging, and report export make **zero network requests**. Source `.jsonl` files are opened strictly read-only (`fs.createReadStream`).
- **One-time online activation, then offline**: When you explicitly run **`EvalDiff: Activate Pro License Key`**, EvalDiff validates your Polar key once against `api.polar.sh` and caches it locally in VS Code `globalState`. Normal daily usage stays 100% offline with zero background telemetry.

---

## Zero-Dependency CI Regression Gate (`--max-removed 0` + `--pr-comment` + `--html-report`)

Enforce regression, score-drop, and **missing/truncated case** thresholds directly in GitHub Actions or GitLab CI with zero `npm install` — post a **privacy-safe concise PR comment** (zero raw prompts/outputs leaked!) and upload a standalone interactive HTML audit report to GitHub Actions Artifacts:

```bash
# Write privacy-safe PR comment + standalone interactive HTML audit report
node bin/evaldiff-gate.js baseline.jsonl candidate.jsonl \
  --max-regressions 0 \
  --max-score-drop 0.02 \
  --max-removed 0 \
  --pr-comment evaldiff-pr-comment.md \
  --html-report evaldiff-audit.html

# Or pipe directly into GitHub CLI (stdout mode via "-"):
node bin/evaldiff-gate.js baseline.jsonl candidate.jsonl --max-removed 0 --pr-comment - | gh pr comment --body-file -
```

Example `--pr-comment` output (exposes a flat-average regression, extracts the judge/Langfuse `scores[].comment`, lists missing case IDs, and never leaks raw `input`/`output` text):

```markdown
**EvalDiff CI Gate [FAIL]** — **1 regression · 1 missing case · 1 improvement** (avg score delta: 0.00)

- **Top regression:** `clip-001` (`1 → 0`, `-1`) — "the 30s rule dropped a hook i'd post at 27s."
- **Missing case IDs (1):** `clip-002`
- **Gate check failed:** Regressions (1) exceeded max allowed (0); removed cases (1) exceeded --max-removed (0)

Full input/output diff stays local or inside access-controlled CI artifacts via `--html-report`.

_Diffed 100% locally with [EvalDiff](https://evaldiff.miaodui.workers.dev/)_
```

Example terminal output when a candidate export silently drops a baseline case:

```text
EvalDiff CI Regression Gate [FAIL]
Files: baseline.jsonl -> candidate.jsonl
Cases: 2 total | 1 matched | 0 regressions | 0 improvements | 1 removed
Avg Score Delta: 0 | Avg Latency Delta: 0ms
Missing case IDs (1): clip-002
FAIL: removed cases (1) exceeded --max-removed (0)
```

Pass `--json` for machine-readable output containing full `removedCount` and `missingCaseIds` arrays, or run **`EvalDiff: Run CI Regression Gate & Copy GitHub Action`** inside your editor to copy a ready-to-commit workflow YAML.

---

## Framework Guides

- [OpenAI Evals JSONL Viewer & Local Regression Diff](https://evaldiff.miaodui.workers.dev/openai-evals-jsonl-viewer)
- [Promptfoo JSONL Regression Diff — Local IDE Workbench](https://evaldiff.miaodui.workers.dev/promptfoo-regression-diff)
- [100% Offline Local Alternative to LangSmith](https://evaldiff.miaodui.workers.dev/langsmith-offline-alternative)
- [Inspect AI Eval JSONL Viewer & Local Regression Diff](https://evaldiff.miaodui.workers.dev/inspect-ai-log-viewer)
- [lm-evaluation-harness JSONL Diff (Q4 vs Q8 Quantizations)](https://evaldiff.miaodui.workers.dev/lm-eval-harness-diff)
- [How to Diff LLM Eval JSONL Files Inside Cursor IDE](https://evaldiff.miaodui.workers.dev/cursor-ai-eval-workflow)

## License & Legal
- MIT License ([LICENSE](./LICENSE)) · [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt)
- Privacy Policy, 30-Day Refund Policy & EULA: [https://evaldiff.miaodui.workers.dev/#privacy](https://evaldiff.miaodui.workers.dev/#privacy)
