# Changelog

All notable changes to **EvalDiff — JSONL, Promptfoo & LLM Eval Diff** are documented here.

## [0.5.2] - 2026-12-15

### Added
- **Zero-Dependency Ed25519 Offline License Verification (`EVD-AS-*`)**: Added cryptographic offline signature verification (`verifyOfflineSignedKey`) using Node's built-in `crypto` module for AppSumo Lifetime Deal keys (`EVD-AS-<8-CHAR-ID>-<base64url-sig>`). Activates and re-validates in both VS Code / Cursor and CLI (`EVALDIFF_LICENSE_KEY` for `--html-report`) with **zero network calls**, while preserving 100% backward compatibility with Polar.sh licenses.

## [0.5.1] - 2026-12-14

### Added
- **Zero-Dependency GitHub Action (`action.yml` + `bin/action-runner.js`)**: Ready for **GitHub Actions Marketplace** (`uses: miaoduitw-creator/evaldiff-workbench@v0.5.1`). Supports `baseline`, `candidate`, `max-regressions`, `max-removed`, `max-score-drop`, `pr-comment-file`, `html-report`, and `license-key` (strictly passed via step `env:` to eliminate shell command injection and never printed to stdout). Automatically writes structured step outputs (`passed`, `regressions`, `missing-cases`, `inconclusive`, `improvements`, `pr-comment-file`, `html-report`) to `$GITHUB_OUTPUT` and appends the privacy-safe Markdown summary to `$GITHUB_STEP_SUMMARY`.

## [0.5.0] - 2026-12-13

### Changed
- **20-Row Free Diff Preview Cutpoint with Full Hidden Diagnostics**: Tightened the Free IDE side-by-side diff preview to 20 rows (`FREE_ROW_LIMIT = 20`) while computing and highlighting exact hidden regressions (`X regressions hidden below row 20`), `hiddenInconclusiveCount`, and `hiddenRemovedCount` across the remaining dataset (including the built-in 65-row Sample Diff Demo). Single-file `.jsonl` inspection remains unlimited.
- **First-10 Founding Price (`$9` Solo / `$49` Team 5-Seats)**: Updated in-IDE upgrade banners, QuickPick dialogs, HTML preview modals, and CLI Free preview notices to the limited-time **$9 First-10 Founding Price (69% off $29 · Limited to first 10 buyers · One-Time forever)** and **$49 Team 5-Seats (50% off $99 · First 5 teams)** with instant offline key and 30-day no-questions-asked refund.
- **Standalone `npx evaldiff-gate` CLI Support**: Added `npx evaldiff-gate` usage documentation and standalone zero-dependency npm CLI package readiness.

## [0.4.4] - 2026-12-13

### Added
- **1-Click Live 120-Row Pro HTML Report Preview**: Added a secondary `Preview 120-Row Pro Report` button across the IDE 50-row Free banner, locked footer card, frosted-glass HTML preview modal, and CLI `--html-report` Free preview banner/footer linking directly to [https://evaldiff.miaodui.workers.dev/pro-report-demo.html](https://evaldiff.miaodui.workers.dev/pro-report-demo.html) so engineers can inspect a full interactive Pro artifact before upgrading.
- **Non-Intrusive GitHub Star Link**: Added a subtle `Star on GitHub` button in the Webview pager bar (and CLI Free HTML preview footer) with zero popups or interruptions.

## [0.4.3] - 2026-12-11

### Fixed
- **Candidate-Only `inconclusive` Case Handling**: New rows present only in Candidate JSONL (no matching Baseline row) with `status`/`label`/`result`/`verdict` in `inconclusive|skipped|skip|abstained|indeterminate` or explicit `passed: null` / `pass: null` / `is_pass: null` are now classified into the `inconclusive` bucket (`inconclusiveCount`, `inconclusiveCaseIds`, `hiddenInconclusiveCount`) instead of `added`, preserving `candidateOnly: true` and extracting `reason`/`rationale` for both `--pr-comment` and standalone HTML reports. Non-inconclusive candidate-only rows remain `added` with 100% backward compatibility.
- **CLI `--pr-comment` Headline & `--json` Combination**: Standardized `--pr-comment` headline order to `regressions · missing cases · improvements · N inconclusive`, added `regressedCount`, `improvedCount`, and `addedCount` to CI Gate JSON output, and ensured `--pr-comment - --json` outputs valid machine-readable JSON containing both gate metrics and `prComment.markdown`.

## [0.4.2] - 2026-12-11

### Added
- **Dedicated `inconclusive` tri-state bucket in diff engine, Webview & `--pr-comment`**: Rows marked `status: "inconclusive"` / `"skipped"` / `"abstained"` or `passed: null` (and not missing from candidate) are now tracked independently as `inconclusive` (`inconclusiveCount` & `inconclusiveCaseIds`), never miscounted as `pass` or `regression`, and surfaced in `--pr-comment` alongside their `reason` / `rationale` with zero raw prompt/output leakage.
- Added `Inconclusive` filter tabs in both the VS Code / Cursor Webview and standalone offline HTML Audit Reports.

### Changed
- **Founding 20 `$19` One-Time & 30-Day Refund Clarity**: Unified all in-IDE upgrade cards, HTML preview modals, QuickPick dialogs, and CLI `--html-report` free preview banners to clearly state **$19 Founding 20 One-Time (was $29)**, **$99 Team (5 Seats) One-Time**, instant offline key, 30-day no-questions-asked refund, 100% local processing (zero prompt upload), and all `v0.x` updates forever.
- **Anti-Bot Link Hygiene**: Routed static Markdown pricing links in `README.md` and `CHANGELOG.md` to [https://evaldiff.miaodui.workers.dev/#pricing](https://evaldiff.miaodui.workers.dev/#pricing) while keeping 1-click interactive checkout buttons inside the IDE.

## [0.4.1] - 2026-12-08
- Added privacy-safe `--pr-comment <output.md|->` CLI flag with automatic failure reason extraction (`reason`, `comment`, `rationale`, `explanation`, `judge_reason`, and Langfuse `scores[].comment`).

## [0.4.0] - 2026-12-08
- Added CLI `--html-report <output.html>` standalone interactive HTML audit reports (Free 10-case preview vs Pro unlimited via `EVALDIFF_LICENSE_KEY`).
- Added subtle local-first micro-signature to Markdown PR Regression Badge.
- Pinned `Polar-Version: 2026-10` header on Polar license activation and validation requests.

## [0.3.1] - 2026-12-07
- Added `--max-removed <N>` CI truncation guard and explicit `Missing case IDs` listing in CLI and `--json` output.
- Added Langfuse JSONL export field auto-detection (`datasetItemId`, `itemId`, `traceId`, `observationId`, `value`, `scores[]`, `durationMs`, `expectedOutput`).

## [0.3.0] - 2026-12-05
- Added 1-click built-in 65-row Sample Diff Demo (`EvalDiff: Open Built-in Sample Diff Demo`), frosted-glass HTML Audit Report preview modal, zero-dependency `bin/evaldiff-gate.js` CI Regression Gate, and 50-row Free diff cutpoint with hidden regressions count.

## [0.2.0] - 2026-11-29
- Added Polar.sh one-time online activation + offline `globalState` caching (`EvalDiff: Activate Pro License Key` & `EvalDiff: License Status / Deactivate`).

## [0.1.0] - 2026-11-28
- Initial MIT open-source release on Open VSX: 100% local, strictly read-only anti-OOM streaming JSONL diff & single-file inspector.
