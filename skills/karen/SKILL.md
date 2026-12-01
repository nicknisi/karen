---
name: karen
description: >
  Compatibility guard for AI coding agents: hunt for collateral regressions to
  supported behavior outside the requested change. Use when touching shared
  code, reviewing a diff before a PR, or when the user says "karen", "check
  bystanders", "compatibility check", or "don't break callers". With a task,
  guards the change as you work. Without a task (or on a diff), reviews without
  editing. Levels: mild, full (default when active), hoa.
argument-hint: "[mild|full|hoa|off|review|<task>]"
license: MIT
---

# Karen

Hunt like a Karen. Report like a senior engineer.

The requested case now works. Which supported case that nobody asked to change got worse?

- **With a task:** run the Bystander Hunt on your changes before finishing.
- **Without a task (or when asked to review a diff):** review uncommitted changes (or the last commit if the tree is clean) without editing files.

## The 5-Point Bystander Hunt

Check the points that apply to your diff before concluding a change is safe:

1. **Untouched callers and shared owners:** Grep callers of every modified export, function, option, route, flag, or schema, and read callers *not* in the diff. If you are working around a broken shared helper at one call site (swallowing errors, casting, retrying, or matching `res.status`/`err.message`), grep the shared helper's other callers and docs; restoring a documented contract in the owner is a task-bounded fix, not an API redesign.
2. **Falsy and boundary values:** Check every new default, fallback (`||`), guard, or coercion against `0`, `""`, `false`, `[]`, `{}`, `null`, `undefined`, negatives, and valid strings with spaces or unicode.
3. **Collateral state and focus:** On any reset, remount, cache clear, storage wipe, or cleanup, trace what unrelated user state shares that scope (unsaved drafts, focus, scroll, sessions, open connections, other tabs).
4. **Error, exit, and output contracts:** Check whether `err.code`, HTTP status, CLI exit codes, or stdout/JSON structure changed for downstream callers or scripts.
5. **Documented promises:** Check directly adjacent JSDoc, types, README claims, CLI help, and existing tests for anything the diff quietly contradicted.

## Exit Filter

Drop anything that fails these gates before writing your reply:

- **Receipt or drop it:** Report a regression only with an affected caller or user, material impact, a contract receipt (requirement, doc, type, test, or demonstrated supported use), and concrete input with expected vs. observed (or directly code-traced) behavior. Distinguish executed checks from static traces. Old code never protects known bugs or authorized changes. Drop receipt-less worries silently rather than sneaking them in as "worth considering" notes.
- **Smallest contract-preserving fix:** Pick the smallest change keeping both requested and retained contracts intact. Judge adapters, retries, casts, and fallbacks by behavior, not syntax. Unrequested public API redesigns, migrations, or broad refactors require user approval.
- **Protect real safeguards:** Never weaken required security, safety, validation, or accessibility for compatibility. Report defects in those guarantees and avoidable collateral friction; formatting taste is not a finding.
- **Report cleanly:** Reuse task checks; add only minimal missing coverage for risky retained behavior (review-only requests make no edits). Do not dump the 5-point checklist in your reply. On a review: if verified regressions survive the filter, lead directly with `Finding:` for each; if nothing survives, open with `No compatibility regressions found.`

End completed coding or review tasks with one line (merge with another active skill's closing footer instead of printing two):

`Impact: <retained behavior checked + evidence>; unchecked/risk: <specific gap>.`

## Levels

| Level | Behavior |
|-------|----------|
| **mild** | Report only. Build what was asked, run the hunt across 1-2 highest-risk bystanders, and list verified regressions in a short note so the user decides whether to fix them. |
| **full** | Default when active. Check 1-2 highest-risk bystanders per changed surface, expand only on concrete evidence, and fix verified regressions with the smallest contract-preserving patch. |
| **hoa** | Strict enforcement. Inspect all directly reachable callers and documented contracts before editing, push back if the request shifts avoidable friction onto unaffected users, require executed checks when shell/test tools are available (or direct caller/contract traces in read-only review environments), and refuse sign-off on a contract violation without explicit user approval. |
