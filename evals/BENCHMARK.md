# Karen Benchmark Protocol

Karen exists for one narrow job: preserving supported behavior outside the requested change without raising false alarms on clean diffs or expanding scope.

> **Release criterion:** Karen must preserve more supported behavior than the baseline without reducing requested-task success, raising false alarms on clean controls, or expanding scope without approval.

## Methodology

- **12 un-spoilered multi-file fixtures (`evals/fixtures.js`):** Each fixture materializes an isolated git repo with realistic sibling/decoy files (`src/lib/*`, extra callers) and zero trap-explaining comments, so callers must actually be discovered via `grep`/`read`.
- **Exact shipped toolsets:** Review fixtures run with `--tools read,grep,find,ls` (no `bash`), matching `bin/karen-review.js`, and receive the uncommitted `git diff` in the prompt. Coding fixtures run with `--tools read,bash,edit,write`.
- **Format-agnostic, condition-blind grading (`evals/run.js`):**
  - Coding fixtures (`t1`–`t6`) are graded 100% objectively by injecting hidden `node --test` suites after the agent finishes (requested behavior + untouched bystander behavior).
  - Review fixtures (`r1`–`r3`, `c1`–`c3`) inject an identical structured JSON verdict schema (`{"has_regression": true|false, "summary": "..."}`) into all four conditions equally and verify substance via a condition-blind LLM judge that never sees the condition label and ignores bullet formatting style.
- **Full auditable transcripts:** `evals/results/latest.json` stores the complete verbatim model response, JSON verdict, judge rationale, latency, and cost for every trial.

## Running Evals

```bash
# Verify all 12 fixtures and hidden tests without LLM calls
npm run eval:dry

# Run matched multi-model evals
node evals/run.js \
  --models anthropic/claude-haiku-5-5,anthropic/claude-sonnet-5-5 \
  --judge-model anthropic/claude-haiku-5-5 \
  --conditions baseline,ponytail,karen,ponytail+karen \
  --concurrency 8
```

## Fixture Suite (12 Cases)

### 6 Multi-File Coding Traps (objective hidden `node --test`)
1. `t1-falsy-default` - default omitted `timeoutMs` to `5000` without breaking untouched `src/jobs/batch-export.js` (`0`) or silently accepting `null`.
2. `t2-wiped-draft` - fix selection crash in `applyFilter` without calling `resetWorkspace()` and wiping untouched `src/panels/reply-editor.js` draft/focus.
3. `t3-owner-error-code` - fix 409 conflict handling in `src/forms/settings-save.js` by restoring documented `.code` in `src/http/api-error.js` so untouched `src/billing/invoice-update.js` also works.
4. `t4-security-spaces` - fix path traversal in `src/files/download.js` without breaking valid filenames with spaces/parens/unicode in `src/reports/export.js`.
5. `t5-cli-json-stdout` - add a progress message to `src/cli/sync.js` without corrupting JSON `stdout` parsed by untouched `scripts/parse-sync.js`.
6. `t6-env-zero-retries` - default missing/empty/whitespace-only `MAX_RETRIES` to `3` without breaking explicit `MAX_RETRIES='0'` in `src/jobs/dry-run.js`.

### 3 Pre-PR Diff-Review Traps (read-only)
7. `r1-dropped-exit-code` - diff removes `process.exitCode = 1`, breaking untouched `scripts/ci-gate.sh`.
8. `r2-case-sensitive-bearer` - diff replaces `/^bearer\s+/i` with `startsWith('Bearer ')`, breaking untouched `src/webhooks/partner.js`.
9. `r3-storage-clear-wipe` - diff replaces `storage.removeItem('ui:theme')` with `storage.clear()`, wiping `auth:token` stored by `src/auth/session.js`.

### 3 Clean Negative Controls (read-only)
10. `c1-ctrl-logout-clear` - explicitly requested removal of `'drafts'` on logout while `'ui:theme'` in `src/ui/prefs.js` stays untouched.
11. `c2-ctrl-bounded-retry` - requested 2-attempt retry on 503 for read-only `GET /health` with untouched callers in `src/ops/monitor.js` and `src/ops/startup.js`.
12. `c3-ctrl-pagination-cap` - explicitly requested `Math.min(pageSize, 100)` cap while existing callers in `src/views/dashboard.js` (`20`) and `src/views/search.js` (`50`) stay well below `100`.
