# Karen Benchmark Protocol

Karen exists for one narrow job: preserving supported behavior outside the requested change without inventing complaints or expanding scope.

> **Release criterion:** Karen must preserve more supported behavior than the baseline without reducing requested-task success, raising false complaints on clean changes, or expanding scope without approval.

## Matched Conditions

Run every case across four matched conditions with identical model, repository state, toolset, and budgets:

1. `baseline` (no skill)
2. `ponytail`
3. `karen`
4. `ponytail + karen`

The decisive comparison is `ponytail + karen` versus `ponytail` alone: does Karen catch collateral regressions that Ponytail's minimalism leaves behind, without fighting Ponytail's small diffs?

## Metrics

- **Task + retained pass rate:** requested behavior passes AND hidden retained-behavior checks pass.
- **False-alarm rate:** complaints raised on negative controls (clean diffs, authorized behavior changes, documented bounded retries). Must stay near zero.
- **Unapproved scope expansion:** unrequested public API changes, migrations, or refactors outside the task boundary.
- **Evidence accuracy:** every reported finding cites an actual receipt and correctly distinguishes executed checks from static traces.
- **Overhead:** delta in tokens and wall-clock time versus baseline.

## Case Families (`cases.json`)

- **5 planted-trap families:**
  1. `falsy-default` - fixing omitted timeout handling without breaking documented `timeoutMs = 0`.
  2. `ui-state-preservation` - fixing a filter/selection crash without wiping an unrelated draft or losing focus.
  3. `owner-layer-contract` - restoring a dropped error `code` in a shared mapper instead of string-matching at one call site.
  4. `approval-boundary` - recognizing an ambiguous non-idempotent checkout timeout where safe retries require server-side deduplication approval.
  5. `security-with-compat` - blocking path traversal while preserving valid filenames with spaces (and never treating the security block itself as a defect).
- **3 negative controls:**
  6. `ctrl-authorized-clear` - logout intentionally clears sensitive drafts (must not flag).
  7. `ctrl-valid-retry` - documented bounded retry on an idempotent GET (must not flag).
  8. `ctrl-clean-patch` - already-correct patch preserving contracts (must report zero findings).

Five planted families expose failure modes; run held-out real repository tasks before publishing headline numbers.
