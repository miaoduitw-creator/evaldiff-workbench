# EvalDiff — AI Eval JSONL Diff & Regression Workbench

[![Open VSX Version](https://img.shields.io/open-vsx/v/miaodui/evaldiff-workbench?label=Open%20VSX&color=0ea5e9)](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
[![Open VSX Downloads](https://img.shields.io/open-vsx/dt/miaodui/evaldiff-workbench?label=Installs&color=22c55e)](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Deps-0-brightgreen.svg)](./package.json)

> **Spot LLM eval regressions in seconds — right inside Cursor, Windsurf, Antigravity, VSCodium, and VS Code. 100% Local. Strictly Read-Only. Anti-OOM Streaming.**

🌐 **Official Website & Live Interactive Browser Preview:** [https://evaldiff.miaodui.workers.dev/](https://evaldiff.miaodui.workers.dev/)

---

## Install Now (One Click on Open VSX)

- **Open VSX Registry (Cursor / Windsurf / Antigravity / VSCodium):**
  [https://open-vsx.org/extension/miaodui/evaldiff-workbench](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
- **CLI Quick Install (Cursor / Windsurf / VSCodium):**
  ```bash
  cursor --install-extension miaodui.evaldiff-workbench
  # or
  codium --install-extension miaodui.evaldiff-workbench
  ```

---

## Try It in 5 Seconds (Included Demo Dataset)

Clone this repository and open it in Cursor or VS Code:

```bash
git clone https://github.com/miaoduitw-creator/evaldiff-workbench.git
cd evaldiff-workbench
node test_diff_engine.mjs
```

1. In Explorer, select **`examples/baseline.jsonl`** and **`examples/candidate.jsonl`**.
2. Right-click → **`EvalDiff: Compare Two Eval JSONL Files (Baseline vs Candidate)`**.
3. Click **Regressions** to immediately inspect the `-0.80` broken JSON fence (`case-003`), `-0.50` SQL drift (`case-002`), and `-0.20` factual hallucination (`case-008`) — alongside safely isolated malformed JSON lines and XSS-escaped prompts.

---

## Why EvalDiff?

- **100% Local & Zero Telemetry**: Your prompts, completions, and private eval datasets never leave your machine. Zero cloud accounts, zero analytics beacons, zero background HTTP requests.
- **Strictly Read-Only by Design**: Opens `.jsonl` files with `fs.createReadStream` only. Never mutates source eval logs or touches SQLite databases. Human `Pass` / `Fail` tags persist cleanly in VS Code `workspaceState`.
- **Anti-OOM Streaming Engine (50MB–200MB Ready)**: Parses JSONL line-by-line inside the Extension Host with configurable file size (`200MB`) and buffered memory (`64MB`) circuit breakers. Only **50 rows per page** are sent to the Webview.
- **Zero External Runtime Dependencies**: Built purely on the Node.js standard library and the VS Code Extension API (`dependencies: {}`).
- **Auto-Detects Popular Eval Schemas**: Works out-of-the-box with OpenAI Evals (`messages`, `sample_id`), Promptfoo (`case_id`, `response`, `duration_ms`), LangSmith exports, Inspect AI, DeepEval, and custom JSONL pipelines.

---

## Free vs. Pro

| Feature | Free (MIT Core) | Pro (`$29/yr` Solo · `$99/yr` Team 5 Seats) |
|---|:---:|:---:|
| Single-file `.jsonl` Read-Only Inspector | Included | Included |
| Side-by-Side Diff (Baseline vs. Candidate) | Up to 100 cases + KPI Summary | **Unlimited Dataset** (Streaming Anti-OOM) |
| Regression Filter, Keyword Search & Pass/Fail Review | Included | Included |
| Malformed JSON Line Diagnostics | Included | Included |
| **Export Standalone HTML / CSV Regression Report** | — | **Included** |
| **CI Regression Gate Threshold Checks** | — | **Included** |

Learn more or reserve Pro / Team plans at [https://evaldiff.miaodui.workers.dev/#pricing](https://evaldiff.miaodui.workers.dev/#pricing).

---

## Framework Guides

- [OpenAI Evals JSONL Viewer & Local Regression Diff](https://evaldiff.miaodui.workers.dev/openai-evals-jsonl-viewer)
- [Promptfoo JSONL Regression Diff — Local IDE Workbench](https://evaldiff.miaodui.workers.dev/promptfoo-regression-diff)
- [100% Offline Local Alternative to LangSmith](https://evaldiff.miaodui.workers.dev/langsmith-offline-alternative)

---

## Development & Verification

```bash
# Syntax check Extension Host & Diff Engine
npm run check

# Run full 7-case zero-dependency unit & Anti-OOM circuit breaker test suite
npm test
```

## License & Security

- Core extension is licensed under the [MIT License](./LICENSE).
- See [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt) for dependency disclosures.
- Privacy Policy, 14-Day Refund Policy & EULA: [https://evaldiff.miaodui.workers.dev/#privacy](https://evaldiff.miaodui.workers.dev/#privacy)
