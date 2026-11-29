# EvalDiff — AI Eval JSONL Diff & Regression Workbench

[![Open VSX Version](https://img.shields.io/open-vsx/v/miaodui/evaldiff-workbench?label=Open%20VSX&color=0ea5e9)](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
[![Open VSX Downloads](https://img.shields.io/open-vsx/dt/miaodui/evaldiff-workbench?label=Installs&color=22c55e)](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Deps-0-brightgreen.svg)](./package.json)

> **Spot LLM eval regressions in seconds — right inside Cursor, Windsurf, Antigravity, VSCodium, and VS Code. 100% Local. Strictly Read-Only. Anti-OOM Streaming.**

🌐 **Official Website & Live Interactive Preview:** [https://evaldiff.miaodui.workers.dev/](https://evaldiff.miaodui.workers.dev/)

---

## Install Now (One Click on Open VSX)

- **Open VSX Registry (Cursor / Windsurf / Antigravity / VSCodium):**
  [https://open-vsx.org/extension/miaodui/evaldiff-workbench](https://open-vsx.org/extension/miaodui/evaldiff-workbench)
- **CLI Quick Install:**
  ```bash
  cursor --install-extension miaodui.evaldiff-workbench
  # or
  codium --install-extension miaodui.evaldiff-workbench
  ```

---

## Try It in 5 Seconds (Included Demo Dataset)

```bash
git clone https://github.com/miaoduitw-creator/evaldiff-workbench.git
cd evaldiff-workbench
npm test
```

1. In Explorer, select **`examples/baseline.jsonl`** and **`examples/candidate.jsonl`**.
2. Right-click → **`EvalDiff: Compare Two Eval JSONL Files (Baseline vs Candidate)`**.
3. Click **Regressions** to immediately inspect the `-0.80` broken JSON fence (`case-003`), `-0.50` SQL drift (`case-002`), and `-0.20` factual hallucination (`case-008`) — plus one-click **Copy PR Badge** (free!).

---

## Free vs. Pro (Instant Polar.sh Activation)

| Feature | Free (MIT Core) | Pro (`$29/yr` Solo · `$99/yr` Team 5 Seats) |
|---|:---:|:---:|
| Single-file `.jsonl` Read-Only Inspector | Unlimited | Unlimited |
| Side-by-Side Diff (Baseline vs. Candidate) | Up to 100 cases + KPI Summary | **Unlimited Dataset** (Streaming Anti-OOM) |
| Regression Filter, Search, Pass/Fail & Copy PR Badge | Included | Included |
| Malformed JSON Line Diagnostics | Included | Included |
| **Export Standalone Offline HTML / CSV Audit Report** | — | **Included** |
| **CI Regression Gate Support** | — | **Included** |

- **Upgrade Solo Pro (`US$ 29/yr`)**: [Buy on Polar.sh](https://buy.polar.sh/polar_cl_nMSyyPwti0sOEmPtdC78FyS0rcU7BnEvuJz0f3VQXpq)
- **Upgrade Team 5-Seat (`US$ 99/yr`)**: [Buy on Polar.sh](https://buy.polar.sh/polar_cl_mOSAPBcVhNeTAbunDHuWjUvrujdvKykymqEDk2nmSat)
- 14-day no-questions-asked refund handled securely via Polar.sh (Merchant of Record).

### How to Activate Your Pro License Key
1. After purchasing on Polar.sh, copy your license key (`EVD-SOLO-...` or `EVD-TEAM-...`).
2. Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **`EvalDiff: Activate Pro License Key`** (or click **Activate License Key** inside the EvalDiff panel).
3. EvalDiff contacts `api.polar.sh` **once** to activate your device and caches your license locally in VS Code `globalState` — normal day-to-day usage remains **100% offline with zero background telemetry**.
4. Run **`EvalDiff: License Status / Deactivate`** anytime to view status, manually re-validate, or clear your local device activation.

---

## Privacy & Architecture Guarantees

- **100% Local & Zero Background Telemetry**: Prompts, outputs, and scores never leave your machine. Zero network calls happen during file parsing, diffing, or report export.
- **Strictly Read-Only**: Opens `.jsonl` files with `fs.createReadStream` only. Never modifies source eval logs or touches SQLite databases.
- **Anti-OOM Streaming Engine**: Parses 50MB–200MB logs line-by-line in the Extension Host with configurable file size (`200MB`) and buffered memory (`64MB`) circuit breakers, streaming only 50 rows per page into the Webview.
- **Zero External Runtime Dependencies**: Pure Node.js standard library + VS Code API (`dependencies: {}`).

---

## Framework Guides

- [OpenAI Evals JSONL Viewer & Local Regression Diff](https://evaldiff.miaodui.workers.dev/openai-evals-jsonl-viewer)
- [Promptfoo JSONL Regression Diff — Local IDE Workbench](https://evaldiff.miaodui.workers.dev/promptfoo-regression-diff)
- [100% Offline Local Alternative to LangSmith](https://evaldiff.miaodui.workers.dev/langsmith-offline-alternative)

## License & Legal
- MIT License ([LICENSE](./LICENSE)) · [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt)
- Privacy Policy, 14-Day Refund Policy & EULA: [https://evaldiff.miaodui.workers.dev/#privacy](https://evaldiff.miaodui.workers.dev/#privacy)
